//! Tiny local HTTP proxy for yt-dlp that resolves hostnames over trusted DNS.
//!
//! In some regions (e.g. Russia since February 2026) YouTube domains are removed from
//! national/ISP DNS, so yt-dlp fails with `getaddrinfo failed` even though the servers
//! themselves are reachable. The proxy listens on 127.0.0.1, resolves every requested
//! host through encrypted DNS (Cloudflare/Google DoH, raced in parallel, then Quad9 DNS
//! as a fallback, with system DNS only as a last resort) and tunnels the TCP connection
//! to the resolved address. yt-dlp is pointed at it with `--proxy`.

use std::{
    collections::HashMap,
    hash::{BuildHasher, Hasher},
    io::{self, Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket},
    sync::{mpsc, Mutex, OnceLock},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const DOH_CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const DOH_TIMEOUT: Duration = Duration::from_secs(4);
const DNS_TIMEOUT: Duration = Duration::from_secs(3);
const UPSTREAM_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(20);
const DNS_CACHE_TTL: Duration = Duration::from_secs(300);
const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_IPS_TO_TRY: usize = 4;

const DOH_ENDPOINTS: &[&str] = &[
    "https://cloudflare-dns.com/dns-query",
    "https://dns.google/resolve",
    "https://1.1.1.1/dns-query",
    "https://8.8.8.8/resolve",
    "https://1.0.0.1/dns-query",
    "https://8.8.4.4/resolve",
];

// Quad9 does not return fake NXDOMAIN answers in Russian networks (unlike plain DNS to
// Google/Cloudflare, which is often spoofed), so it is a reliable fallback when all
// DNS-over-HTTPS endpoints are blocked.
const DNS_SERVERS: &[&str] = &["9.9.9.9:53", "149.112.112.112:53"];

struct DnsCacheEntry {
    ips: Vec<IpAddr>,
    expires: Instant,
}

static PROXY_PORT: OnceLock<Option<u16>> = OnceLock::new();
static DNS_CACHE: OnceLock<Mutex<HashMap<String, DnsCacheEntry>>> = OnceLock::new();

/// Returns the local proxy URL for yt-dlp. If the user already configured an upstream
/// proxy through standard environment variables, let yt-dlp use it instead.
pub fn proxy_url_for_ytdlp() -> Option<String> {
    if has_env_proxy() {
        return None;
    }
    let port = (*PROXY_PORT.get_or_init(start_proxy))?;
    Some(format!("http://127.0.0.1:{port}"))
}

fn has_env_proxy() -> bool {
    ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"].iter().any(|name| {
        [name.to_string(), name.to_ascii_lowercase()].iter().any(|key| {
            std::env::var(key).map(|value| !value.trim().is_empty()).unwrap_or(false)
        })
    })
}

fn start_proxy() -> Option<u16> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(client) = stream else { continue };
            thread::spawn(move || {
                let _ = serve_client(client);
            });
        }
    });
    Some(port)
}

fn serve_client(mut client: TcpStream) -> io::Result<()> {
    client.set_read_timeout(Some(HANDSHAKE_TIMEOUT))?;
    client.set_write_timeout(Some(HANDSHAKE_TIMEOUT))?;
    let Some(header_bytes) = read_header(&mut client)? else { return Ok(()); };
    let header_text = String::from_utf8_lossy(&header_bytes);
    let mut lines = header_text.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let version = parts.next().unwrap_or("HTTP/1.1");

    if method.eq_ignore_ascii_case("CONNECT") {
        let Some((host, port)) = split_host_port(target, 443) else {
            write_error(&mut client, "400 Bad Request");
            return Ok(());
        };
        let Some(upstream) = connect_target(&host, port) else {
            write_error(&mut client, "502 Bad Gateway");
            return Ok(());
        };
        client.write_all(b"HTTP/1.1 200 Connection Established\r\nProxy-Agent: ClipperClitor\r\n\r\n")?;
        client.flush()?;
        client.set_read_timeout(None)?;
        client.set_write_timeout(None)?;
        upstream.set_read_timeout(None)?;
        upstream.set_write_timeout(None)?;
        let _ = tunnel(client, upstream);
        return Ok(());
    }

    // Plain HTTP through the proxy (absolute-form request target). HTTPS from yt-dlp
    // always uses CONNECT, this is only a fallback for non-encrypted URLs.
    let lower_target = target.to_ascii_lowercase();
    if lower_target.starts_with("http://") {
        let Some((host, port, path)) = split_http_target(target) else {
            write_error(&mut client, "400 Bad Request");
            return Ok(());
        };
        let Some(mut upstream) = connect_target(&host, port) else {
            write_error(&mut client, "502 Bad Gateway");
            return Ok(());
        };
        let mut out = String::new();
        out.push_str(&format!("{method} {path} {version}\r\n"));
        for line in lines {
            if line.is_empty() { continue; }
            let lower = line.to_ascii_lowercase();
            if lower.starts_with("proxy-connection:") || lower.starts_with("proxy-authorization:") || lower.starts_with("connection:") {
                continue;
            }
            out.push_str(line);
            out.push_str("\r\n");
        }
        out.push_str("Connection: close\r\n\r\n");
        upstream.write_all(out.as_bytes())?;
        upstream.flush()?;
        client.set_read_timeout(None)?;
        client.set_write_timeout(None)?;
        upstream.set_read_timeout(None)?;
        upstream.set_write_timeout(None)?;
        let _ = tunnel(client, upstream);
        return Ok(());
    }

    write_error(&mut client, "405 Method Not Allowed");
    Ok(())
}

fn read_header(stream: &mut TcpStream) -> io::Result<Option<Vec<u8>>> {
    let mut buf = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    loop {
        match stream.read(&mut byte) {
            Ok(0) => return Ok(None),
            Ok(_) => {
                buf.push(byte[0]);
                if buf.ends_with(b"\r\n\r\n") {
                    return Ok(Some(buf));
                }
                if buf.len() >= MAX_HEADER_BYTES {
                    return Ok(None);
                }
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

fn write_error(stream: &mut TcpStream, status: &str) {
    let response = format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn tunnel(client: TcpStream, upstream: TcpStream) -> io::Result<()> {
    let mut client_reader = client.try_clone()?;
    let mut upstream_writer = upstream.try_clone()?;
    let upload = thread::spawn(move || {
        let _ = io::copy(&mut client_reader, &mut upstream_writer);
        let _ = upstream_writer.shutdown(Shutdown::Write);
    });
    let mut upstream_reader = upstream;
    let mut client_writer = client;
    let _ = io::copy(&mut upstream_reader, &mut client_writer);
    let _ = client_writer.shutdown(Shutdown::Write);
    let _ = upload.join();
    Ok(())
}

fn connect_target(host: &str, port: u16) -> Option<TcpStream> {
    let ips = resolve_host(host).ok()?;
    let mut last_error = None;
    for ip in ips.iter().take(MAX_IPS_TO_TRY) {
        match TcpStream::connect_timeout(&SocketAddr::new(*ip, port), UPSTREAM_CONNECT_TIMEOUT) {
            Ok(stream) => return Some(stream),
            Err(error) => last_error = Some(error),
        }
    }
    let _ = last_error;
    None
}

fn split_host_port(target: &str, default_port: u16) -> Option<(String, u16)> {
    let target = target.trim();
    if target.is_empty() || target.contains(char::is_whitespace) {
        return None;
    }
    if let Some(rest) = target.strip_prefix('[') {
        let end = rest.find(']')?;
        let host = &rest[..end];
        let after = &rest[end + 1..];
        let port = if after.is_empty() {
            default_port
        } else {
            after.strip_prefix(':')?.parse::<u16>().ok()?
        };
        if host.is_empty() { return None; }
        return Some((host.to_string(), port));
    }
    if target.matches(':').count() > 1 {
        return Some((target.to_string(), default_port));
    }
    match target.rsplit_once(':') {
        Some((host, port)) if !host.is_empty() && !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => {
            Some((host.to_string(), port.parse::<u16>().ok()?))
        }
        Some(_) => None,
        None => Some((target.to_string(), default_port)),
    }
}

fn split_http_target(target: &str) -> Option<(String, u16, String)> {
    let rest = target.get(7..)?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let authority = authority.rsplit_once('@').map(|(_, host)| host).unwrap_or(authority);
    let mut path = rest[end..].to_string();
    if let Some(hash) = path.find('#') {
        path.truncate(hash);
    }
    if path.is_empty() {
        path.push('/');
    } else if path.starts_with('?') {
        path.insert(0, '/');
    }
    let (host, port) = split_host_port(authority, 80)?;
    Some((host, port, path))
}

fn resolve_host(host: &str) -> Result<Vec<IpAddr>, String> {
    let normalized = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if normalized.is_empty() { return Err("пустое имя хоста".into()); }
    if let Ok(ip) = normalized.parse::<IpAddr>() {
        return Ok(vec![ip]);
    }
    if normalized == "localhost" {
        return Ok(vec![IpAddr::V4(Ipv4Addr::LOCALHOST)]);
    }
    if let Some(ips) = cache_get(&normalized) {
        return Ok(ips);
    }
    let mut ips = resolve_via_doh(&normalized, "A", 1);
    if ips.is_empty() {
        ips = resolve_via_quad9(&normalized, 1);
    }
    if ips.is_empty() {
        ips = resolve_via_doh(&normalized, "AAAA", 28);
    }
    if ips.is_empty() {
        ips = resolve_via_quad9(&normalized, 28);
    }
    if ips.is_empty() {
        ips = resolve_system(&normalized);
    }
    if ips.is_empty() {
        return Err(format!("не удалось определить адрес {normalized}"));
    }
    // Prefer IPv4: YouTube handles IPv6 poorly, and yt-dlp is also told --force-ipv4.
    ips.sort_by_key(|ip| u8::from(ip.is_ipv6()));
    ips.dedup();
    cache_put(&normalized, &ips);
    Ok(ips)
}

fn resolve_system(host: &str) -> Vec<IpAddr> {
    let mut ips = Vec::new();
    if let Ok(addrs) = (host, 443u16).to_socket_addrs() {
        for addr in addrs {
            let ip = addr.ip();
            if !ips.contains(&ip) { ips.push(ip); }
        }
    }
    ips
}

fn cache_get(host: &str) -> Option<Vec<IpAddr>> {
    let cache = DNS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = cache.lock().ok()?;
    let entry = map.get(host)?;
    if entry.expires <= Instant::now() {
        map.remove(host);
        return None;
    }
    Some(entry.ips.clone())
}

fn cache_put(host: &str, ips: &[IpAddr]) {
    let cache = DNS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut map) = cache.lock() {
        map.insert(host.to_string(), DnsCacheEntry { ips: ips.to_vec(), expires: Instant::now() + DNS_CACHE_TTL });
    }
}

fn doh_client() -> Option<&'static reqwest::blocking::Client> {
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .user_agent(format!("ClipperClitor/{}", env!("CARGO_PKG_VERSION")))
                .no_proxy()
                .connect_timeout(DOH_CONNECT_TIMEOUT)
                .timeout(DOH_TIMEOUT)
                .build()
                .ok()
        })
        .as_ref()
}

/// Queries all DoH endpoints in parallel and returns the first valid answer. Racing them
/// avoids multi-second stalls when some endpoints are blocked by DPI while others work.
fn resolve_via_doh(host: &str, record_type: &str, expected_type: u64) -> Vec<IpAddr> {
    let Some(client) = doh_client() else { return Vec::new() };
    let (sender, receiver) = mpsc::channel();
    for base in DOH_ENDPOINTS {
        let url = format!("{base}?name={host}&type={record_type}");
        let sender = sender.clone();
        thread::spawn(move || {
            if let Some(ips) = query_doh_endpoint(client, &url, expected_type) {
                let _ = sender.send(ips);
            }
        });
    }
    drop(sender);
    receiver.recv_timeout(DOH_TIMEOUT + Duration::from_millis(500)).unwrap_or_default()
}

fn query_doh_endpoint(client: &reqwest::blocking::Client, url: &str, expected_type: u64) -> Option<Vec<IpAddr>> {
    let response = client.get(url).header("accept", "application/dns-json").send().ok()?;
    if !response.status().is_success() { return None; }
    let text = response.text().ok()?;
    let json = serde_json::from_str::<serde_json::Value>(&text).ok()?;
    if json.get("Status").and_then(|value| value.as_u64()) != Some(0) { return None; }
    let ips = parse_doh_answers(&json, expected_type);
    if ips.is_empty() { None } else { Some(ips) }
}

fn parse_doh_answers(json: &serde_json::Value, expected_type: u64) -> Vec<IpAddr> {
    let mut ips = Vec::new();
    let Some(answers) = json.get("Answer").and_then(|value| value.as_array()) else { return ips };
    for answer in answers {
        if answer.get("type").and_then(|value| value.as_u64()) != Some(expected_type) {
            continue;
        }
        let Some(data) = answer.get("data").and_then(|value| value.as_str()) else { continue };
        let ip = match expected_type {
            1 => data.parse::<Ipv4Addr>().ok().map(IpAddr::V4),
            28 => data.parse::<Ipv6Addr>().ok().map(IpAddr::V6),
            _ => None,
        };
        if let Some(ip) = ip {
            if !ips.contains(&ip) { ips.push(ip); }
        }
    }
    ips
}

/// Resolves a host through Quad9's plain DNS service. It is only used when every DoH
/// endpoint fails; Quad9 does not spoof YouTube domains in Russian networks.
fn resolve_via_quad9(host: &str, qtype: u16) -> Vec<IpAddr> {
    let id = next_dns_id();
    let Some(query) = build_dns_query(id, host, qtype) else { return Vec::new() };
    for server in DNS_SERVERS {
        let Ok(addr) = server.parse::<SocketAddr>() else { continue };
        let Some((truncated, udp_ips)) = udp_dns_exchange(addr, &query, id, qtype) else { continue };
        if !truncated {
            return udp_ips;
        }
        if let Some(tcp_ips) = tcp_dns_exchange(addr, &query, id, qtype) {
            return tcp_ips;
        }
    }
    Vec::new()
}

fn next_dns_id() -> u16 {
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u32(std::process::id());
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    hasher.write_u128(nanos);
    (hasher.finish() & 0xFFFF) as u16
}

fn build_dns_query(id: u16, host: &str, qtype: u16) -> Option<Vec<u8>> {
    let host = host.trim().trim_end_matches('.');
    if host.is_empty() || host.len() > 253 {
        return None;
    }
    let mut out = Vec::with_capacity(32 + host.len());
    out.extend_from_slice(&id.to_be_bytes());
    out.extend_from_slice(&[0x01, 0x00]); // standard query, recursion desired
    out.extend_from_slice(&1u16.to_be_bytes()); // QDCOUNT
    out.extend_from_slice(&[0, 0, 0, 0, 0, 0]); // ANCOUNT, NSCOUNT, ARCOUNT
    for label in host.split('.') {
        if label.is_empty() || label.len() > 63 {
            return None;
        }
        out.push(label.len() as u8);
        out.extend_from_slice(label.as_bytes());
    }
    out.push(0);
    out.extend_from_slice(&qtype.to_be_bytes());
    out.extend_from_slice(&1u16.to_be_bytes()); // IN
    Some(out)
}

fn skip_dns_name(bytes: &[u8], mut offset: usize) -> Option<usize> {
    let mut labels = 0usize;
    loop {
        let len = *bytes.get(offset)?;
        if len & 0xC0 == 0xC0 {
            bytes.get(offset + 1)?;
            return Some(offset + 2);
        }
        if len & 0xC0 != 0 {
            return None;
        }
        offset += 1;
        if len == 0 {
            return Some(offset);
        }
        offset = offset.checked_add(len as usize)?;
        if offset > bytes.len() {
            return None;
        }
        labels += 1;
        if labels > 127 {
            return None;
        }
    }
}

/// Parses a DNS response. Returns `None` for malformed/error responses, otherwise
/// `(truncated, ips)`; NXDOMAIN is treated as a valid empty answer.
fn parse_dns_response(bytes: &[u8], expected_id: u16, qtype: u16) -> Option<(bool, Vec<IpAddr>)> {
    if bytes.len() < 12 {
        return None;
    }
    if u16::from_be_bytes([bytes[0], bytes[1]]) != expected_id {
        return None;
    }
    let flags = u16::from_be_bytes([bytes[2], bytes[3]]);
    if flags & 0x8000 == 0 {
        return None;
    }
    if flags & 0x0200 != 0 {
        return Some((true, Vec::new()));
    }
    let rcode = flags & 0x000F;
    if rcode == 3 {
        return Some((false, Vec::new()));
    }
    if rcode != 0 {
        return None;
    }
    let qdcount = u16::from_be_bytes([bytes[4], bytes[5]]) as usize;
    let ancount = u16::from_be_bytes([bytes[6], bytes[7]]) as usize;
    let mut offset = 12usize;
    for _ in 0..qdcount {
        offset = skip_dns_name(bytes, offset)?;
        offset = offset.checked_add(4)?;
        if offset > bytes.len() {
            return None;
        }
    }
    let mut ips = Vec::new();
    for _ in 0..ancount {
        offset = skip_dns_name(bytes, offset)?;
        if offset + 10 > bytes.len() {
            return None;
        }
        let rtype = u16::from_be_bytes([bytes[offset], bytes[offset + 1]]);
        let class = u16::from_be_bytes([bytes[offset + 2], bytes[offset + 3]]);
        let rdlength = u16::from_be_bytes([bytes[offset + 8], bytes[offset + 9]]) as usize;
        offset += 10;
        let end = offset.checked_add(rdlength)?;
        if end > bytes.len() {
            return None;
        }
        if class == 1 {
            if rtype == 1 && qtype == 1 && rdlength == 4 {
                let ip = IpAddr::V4(Ipv4Addr::new(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]));
                if !ips.contains(&ip) { ips.push(ip); }
            } else if rtype == 28 && qtype == 28 && rdlength == 16 {
                let mut octets = [0u8; 16];
                octets.copy_from_slice(&bytes[offset..end]);
                let ip = IpAddr::V6(Ipv6Addr::from(octets));
                if !ips.contains(&ip) { ips.push(ip); }
            }
        }
        offset = end;
    }
    Some((false, ips))
}

fn udp_dns_exchange(addr: SocketAddr, query: &[u8], id: u16, qtype: u16) -> Option<(bool, Vec<IpAddr>)> {
    let bind = if addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" };
    let socket = UdpSocket::bind(bind).ok()?;
    socket.set_write_timeout(Some(DNS_TIMEOUT)).ok()?;
    socket.connect(addr).ok()?;
    socket.send(query).ok()?;
    let deadline = Instant::now() + DNS_TIMEOUT;
    let mut buf = [0u8; 4096];
    loop {
        let remaining = deadline.checked_duration_since(Instant::now())?;
        if remaining.is_zero() {
            return None;
        }
        socket.set_read_timeout(Some(remaining)).ok()?;
        let len = socket.recv(&mut buf).ok()?;
        if len < 12 || u16::from_be_bytes([buf[0], buf[1]]) != id {
            continue;
        }
        return parse_dns_response(&buf[..len], id, qtype);
    }
}

fn tcp_dns_exchange(addr: SocketAddr, query: &[u8], id: u16, qtype: u16) -> Option<Vec<IpAddr>> {
    let mut stream = TcpStream::connect_timeout(&addr, DNS_TIMEOUT).ok()?;
    stream.set_read_timeout(Some(DNS_TIMEOUT)).ok()?;
    stream.set_write_timeout(Some(DNS_TIMEOUT)).ok()?;
    let query_len = u16::try_from(query.len()).ok()?;
    let mut framed = Vec::with_capacity(2 + query.len());
    framed.extend_from_slice(&query_len.to_be_bytes());
    framed.extend_from_slice(query);
    stream.write_all(&framed).ok()?;
    stream.flush().ok()?;
    let mut len_buf = [0u8; 2];
    stream.read_exact(&mut len_buf).ok()?;
    let resp_len = u16::from_be_bytes(len_buf) as usize;
    if resp_len < 12 {
        return None;
    }
    let mut resp = vec![0u8; resp_len];
    stream.read_exact(&mut resp).ok()?;
    let (truncated, ips) = parse_dns_response(&resp, id, qtype)?;
    if truncated {
        return None;
    }
    Some(ips)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn push_answer(out: &mut Vec<u8>, rtype: u16, rdata: &[u8]) {
        out.extend_from_slice(&[0xC0, 0x0C]);
        out.extend_from_slice(&rtype.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&60u32.to_be_bytes());
        out.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        out.extend_from_slice(rdata);
    }

    fn youtube_dns_response(flags: u16, include_a: bool) -> Vec<u8> {
        let answers: u16 = if include_a { 3 } else { 1 };
        let mut out = vec![0x12, 0x34];
        out.extend_from_slice(&flags.to_be_bytes());
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&answers.to_be_bytes());
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&[
            3, b'w', b'w', b'w', 7, b'y', b'o', b'u', b't', b'u', b'b', b'e', 3, b'c', b'o', b'm', 0,
        ]);
        out.extend_from_slice(&[0, 1, 0, 1]);
        // A CNAME record first: the parser must skip it and still pick the A record.
        push_answer(&mut out, 5, &[0xC0, 0x0C, 0x00]);
        if include_a {
            push_answer(&mut out, 1, &[142, 251, 153, 4]);
            push_answer(&mut out, 1, &[142, 251, 154, 4]);
        }
        out
    }

    #[test]
    fn builds_dns_queries_for_a_and_aaaa() {
        let query = build_dns_query(0x1234, "www.youtube.com", 1).unwrap();
        assert_eq!(&query[..12], &[0x12, 0x34, 0x01, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
        assert_eq!(&query[12..16], &[3, b'w', b'w', b'w']);
        assert_eq!(&query[query.len() - 5..], &[0, 0, 1, 0, 1]);
        let query = build_dns_query(0x1234, "www.youtube.com.", 28).unwrap();
        assert_eq!(&query[query.len() - 5..], &[0, 0, 28, 0, 1]);
        assert!(build_dns_query(1, "", 1).is_none());
        assert!(build_dns_query(1, "bad..example.com", 1).is_none());
    }

    #[test]
    fn parses_dns_a_answers_with_cname_and_rejects_other_ids() {
        let response = youtube_dns_response(0x8180, true);
        let (truncated, ips) = parse_dns_response(&response, 0x1234, 1).unwrap();
        assert!(!truncated);
        assert_eq!(ips, vec![
            IpAddr::V4(Ipv4Addr::new(142, 251, 153, 4)),
            IpAddr::V4(Ipv4Addr::new(142, 251, 154, 4)),
        ]);
        assert!(parse_dns_response(&response, 0x9999, 1).is_none());
        let aaaa_only = parse_dns_response(&response, 0x1234, 28).unwrap();
        assert!(aaaa_only.1.is_empty());
    }

    #[test]
    fn parses_dns_truncated_and_nxdomain_responses() {
        let truncated = parse_dns_response(&youtube_dns_response(0x8380, false), 0x1234, 1).unwrap();
        assert!(truncated.0);
        let nxdomain = parse_dns_response(&youtube_dns_response(0x8183, false), 0x1234, 1).unwrap();
        assert!(!nxdomain.0);
        assert!(nxdomain.1.is_empty());
    }

    #[test]
    fn parses_doh_a_answers_and_skips_other_types() {
        let json: serde_json::Value = serde_json::from_str(
            r#"{"Status":0,"Answer":[
                {"name":"www.youtube.com.","type":5,"TTL":10,"data":"youtube-ui.l.google.com."},
                {"name":"www.youtube.com.","type":1,"TTL":60,"data":"142.251.153.4"},
                {"name":"www.youtube.com.","type":1,"TTL":60,"data":"142.251.154.4"},
                {"name":"www.youtube.com.","type":1,"TTL":60,"data":"142.251.153.4"}
            ]}"#,
        ).unwrap();
        let ips = parse_doh_answers(&json, 1);
        assert_eq!(ips, vec![
            IpAddr::V4(Ipv4Addr::new(142, 251, 153, 4)),
            IpAddr::V4(Ipv4Addr::new(142, 251, 154, 4)),
        ]);
    }

    #[test]
    fn parses_doh_aaaa_answers() {
        let json: serde_json::Value = serde_json::from_str(
            r#"{"Status":0,"Answer":[{"name":"example.com.","type":28,"TTL":60,"data":"2606:2800:220:1:248:1893:25c8:1946"}]}"#,
        ).unwrap();
        let ips = parse_doh_answers(&json, 28);
        assert_eq!(ips.len(), 1);
        assert!(ips[0].is_ipv6());
    }

    #[test]
    fn splits_connect_authorities() {
        assert_eq!(split_host_port("www.youtube.com:443", 443), Some(("www.youtube.com".into(), 443)));
        assert_eq!(split_host_port("example.com", 80), Some(("example.com".into(), 80)));
        assert_eq!(split_host_port("[2001:db8::1]:8443", 443), Some(("2001:db8::1".into(), 8443)));
        assert_eq!(split_host_port("[2001:db8::1]", 443), Some(("2001:db8::1".into(), 443)));
        assert_eq!(split_host_port("", 443), None);
    }

    #[test]
    fn splits_plain_http_targets() {
        assert_eq!(
            split_http_target("http://example.com/watch?v=1#frag"),
            Some(("example.com".into(), 80, "/watch?v=1".into()))
        );
        assert_eq!(
            split_http_target("http://example.com:8080"),
            Some(("example.com".into(), 8080, "/".into()))
        );
        assert_eq!(
            split_http_target("http://example.com?x=1"),
            Some(("example.com".into(), 80, "/?x=1".into()))
        );
    }

    #[test]
    #[ignore = "requires network access"]
    fn live_doh_resolves_youtube() {
        let ips = resolve_via_doh("www.youtube.com", "A", 1);
        assert!(!ips.is_empty(), "DoH returned no IPv4 addresses");
        let mut ips = ips;
        ips.sort();
        ips.dedup();
        assert!(ips.iter().all(|ip| ip.is_ipv4()));
    }

    #[test]
    #[ignore = "requires network access"]
    fn live_quad9_resolves_youtube() {
        let ips = resolve_via_quad9("www.youtube.com", 1);
        assert!(!ips.is_empty(), "Quad9 returned no IPv4 addresses");
        assert!(ips.iter().all(|ip| ip.is_ipv4()));
    }

    #[test]
    #[ignore = "requires network access"]
    fn live_proxy_tunnels_https() {
        let proxy = proxy_url_for_ytdlp().expect("local proxy should start");
        let client = reqwest::blocking::Client::builder()
            .proxy(reqwest::Proxy::http(&proxy).unwrap())
            .timeout(Duration::from_secs(25))
            .build()
            .unwrap();
        let response = client.get("https://www.youtube.com/generate_204").send().unwrap();
        assert!(response.status().is_success() || response.status().as_u16() == 204, "unexpected status {}", response.status());
    }

    #[test]
    #[ignore = "requires network access and CLIPPER_TEST_YTDLP pointing to yt-dlp.exe"]
    fn live_ytdlp_fetches_youtube_through_proxy() {
        let ytdlp = std::env::var("CLIPPER_TEST_YTDLP").expect("set CLIPPER_TEST_YTDLP to yt-dlp.exe");
        let proxy = proxy_url_for_ytdlp().expect("local proxy should start");
        let output = std::process::Command::new(&ytdlp)
            .args([
                "--proxy", &proxy, "--force-ipv4", "--socket-timeout", "30", "--retries", "3",
                "--no-warnings", "--no-playlist", "--skip-download",
                "--print", "%(id)s|%(title)s", "https://youtu.be/kCWbBfUh9oU",
            ])
            .output()
            .expect("failed to run yt-dlp");
        assert!(output.status.success(), "yt-dlp failed: {}", String::from_utf8_lossy(&output.stderr));
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(stdout.contains("kCWbBfUh9oU"), "unexpected yt-dlp output: {stdout}");
    }
}
