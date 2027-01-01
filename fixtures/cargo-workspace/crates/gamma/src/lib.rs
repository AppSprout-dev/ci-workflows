pub fn ping() -> &'static str {
    "gamma"
}

#[cfg(test)]
mod tests {
    use super::ping;

    #[test]
    fn pings() {
        assert_eq!(ping(), "gamma");
    }
}
