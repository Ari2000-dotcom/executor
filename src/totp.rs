//! Standard 6 digit TOTP (RFC 6238, SHA1, 30 second step), the same as an authenticator app.

use hmac::{Hmac, KeyInit, Mac};
use sha1::Sha1;

pub fn code_now(secret: &str) -> Option<String> {
    let clean: String = secret
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-' && *c != '=')
        .collect::<String>()
        .to_uppercase();
    let key = base32::decode(base32::Alphabet::Rfc4648 { padding: false }, &clean)?;
    let step = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_secs()
        / 30;
    code_at(&key, step)
}

fn code_at(key: &[u8], step: u64) -> Option<String> {
    let mut mac = Hmac::<Sha1>::new_from_slice(key).ok()?;
    mac.update(&step.to_be_bytes());
    let h = mac.finalize().into_bytes();
    let off = (h[19] & 0x0f) as usize;
    let bin = ((h[off] as u32 & 0x7f) << 24)
        | ((h[off + 1] as u32) << 16)
        | ((h[off + 2] as u32) << 8)
        | (h[off + 3] as u32);
    Some(format!("{:06}", bin % 1_000_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_garbage_secret() {
        assert!(code_now("!!!").is_none());
    }

    /// Published test values from RFC 6238, cut to 6 digits.
    #[test]
    fn matches_rfc_6238() {
        let key = b"12345678901234567890";
        assert_eq!(code_at(key, 59 / 30).unwrap(), "287082");
        assert_eq!(code_at(key, 1_111_111_109 / 30).unwrap(), "081804");
        assert_eq!(code_at(key, 2_000_000_000 / 30).unwrap(), "279037");
    }

    #[test]
    fn gives_six_digits() {
        let c = code_now("JBSWY3DPEHPK3PXP").unwrap();
        assert_eq!(c.len(), 6);
        assert!(c.chars().all(|x| x.is_ascii_digit()));
    }
}
