#include "csitest.hpp"

int main() {
	return csitest::validate([](csitest::input& in) {
		in.test_case([](auto& row) {
			row.skip_whitespace();
			const auto n = row.integer("n", 0, 100000);
			row.feature("zero", n == 0);
			row.skip_whitespace();
		});
	});
}
