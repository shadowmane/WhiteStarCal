//! Which computer this copy of White Star Calibration runs on, recorded with every audit
//! entry so the log shows where each action came from.

use std::net::{IpAddr, ToSocketAddrs, UdpSocket};
use std::sync::OnceLock;

static THIS_COMPUTER: OnceLock<Option<String>> = OnceLock::new();

/// The longest name kept (the audit column's size).
const MAX_LEN: usize = 255;

/// Works out this computer's name on first use. `server` is the database server's
/// host, used only when the computer has no name: the IP address it reaches the
/// server from is recorded instead.
pub(crate) fn init(server: Option<&str>) {
    THIS_COMPUTER.get_or_init(|| detect(server));
}

/// This computer's name, or its IP address when it has no name.
pub fn this_computer() -> Option<String> {
    THIS_COMPUTER.get_or_init(|| detect(None)).clone()
}

fn detect(server: Option<&str>) -> Option<String> {
    host_name()
        .or_else(|| local_address(server))
        .map(|n| n.chars().take(MAX_LEN).collect())
}

fn host_name() -> Option<String> {
    let clean = |s: String| {
        let s = s.trim().to_string();
        (!s.is_empty() && !s.eq_ignore_ascii_case("localhost")).then_some(s)
    };
    #[cfg(windows)]
    let found = std::env::var("COMPUTERNAME").ok().and_then(clean);
    #[cfg(not(windows))]
    let found = ["/proc/sys/kernel/hostname", "/etc/hostname"]
        .iter()
        .find_map(|p| std::fs::read_to_string(p).ok().and_then(clean))
        .or_else(|| std::env::var("HOSTNAME").ok().and_then(clean));
    found
}

/// The address this computer would use to reach `server` (or the internet). A UDP
/// "connection" only picks the route; nothing is sent.
fn local_address(server: Option<&str>) -> Option<String> {
    let target = server
        .filter(|h| !h.trim().is_empty())
        .and_then(|h| (h.trim(), 9).to_socket_addrs().ok()?.next())
        .or_else(|| ("8.8.8.8", 53).to_socket_addrs().ok()?.next())?;
    let bind: IpAddr = if target.is_ipv4() {
        [0, 0, 0, 0].into()
    } else {
        [0u16; 8].into()
    };
    let socket = UdpSocket::bind((bind, 0)).ok()?;
    socket.connect(target).ok()?;
    let ip = socket.local_addr().ok()?.ip();
    (!ip.is_unspecified() && !ip.is_loopback()).then(|| ip.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_computer_has_a_name_or_an_address() {
        let name = this_computer().expect("a computer name");
        assert!(!name.trim().is_empty());
        assert!(name.chars().count() <= MAX_LEN);
    }

    #[test]
    fn a_local_address_is_never_loopback() {
        if let Some(ip) = local_address(Some("127.0.0.1")) {
            panic!("loopback isn't a useful address: {ip}");
        }
    }
}
