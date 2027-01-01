pub fn add_then_double(left: i32, right: i32) -> i32 {
    alpha::add(left, right) * 2
}

#[cfg(test)]
mod tests {
    use super::add_then_double;

    #[test]
    fn doubles_the_sum() {
        assert_eq!(add_then_double(1, 2), 6);
    }
}
