pub fn root_name() -> &'static str {
    "rootpkg"
}

#[cfg(test)]
mod tests {
    use super::root_name;

    #[test]
    fn names_root() {
        assert_eq!(root_name(), "rootpkg");
    }
}
