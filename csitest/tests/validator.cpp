#include "csitest.hpp"

#include <cstdlib>
#include <iostream>
#include <limits>
#include <sstream>
#include <string>

template <class Check>
void check_input(const char* data, Check check, int expected, const std::string& diagnostic = {}) {
	std::istringstream source(data);
	std::ostringstream errors;
	const auto status = csitest::validate(check, source, errors);
	if (status != expected || errors.str().find(diagnostic) == std::string::npos) {
		std::cerr << "unexpected result for [" << data << "]: " << status << " " << errors.str() << '\n';
		std::exit(1);
	}
}

int main() {
	const auto bounds = [](csitest::input& in) {
		const auto a = in.integer("a", std::numeric_limits<long long>::min(), 0LL);
		in.newline();
		const auto b = in.integer("b", 0ULL, std::numeric_limits<unsigned long long>::max());
		in.require(a == std::numeric_limits<long long>::min() &&
					   b == std::numeric_limits<unsigned long long>::max(),
				   "wrong parsed value");
		in.optional_newline();
	};
	check_input("-9223372036854775808\r\n18446744073709551615", bounds, 1, "expected LF");
	check_input("-9223372036854775808\n18446744073709551615\n", bounds, 0);
	check_input("-9223372036854775809\n1", bounds, 1, "(a)");
	check_input("-9223372036854775808\n18446744073709551616", bounds, 1, "line 2, column 1 (b)");
	check_input("-9223372036854775808\n1", bounds, 1, "wrong parsed value");

	const auto pair = [](csitest::input& in) {
		in.integer("a", -10, 10);
		in.space();
		in.integer("b", -10, 10);
		in.optional_newline();
	};
	check_input("0 -10", pair, 0);
	check_input("10 0\r\n", pair, 1, "expected LF");
	check_input("10 11", pair, 1, "line 1, column 4 (b)");
	check_input("1  2", pair, 1, "line 1, column 3 (b)");
	check_input("1 2\n0", pair, 1, "line 2, column 1");
	for (const auto* invalid : {"", "+1 2", "01 2", "-0 2", "1", "1\t2", "1 2.0", "1 2\r", "1 2\n\n"})
		check_input(invalid, pair, 1);
	const auto record = [](csitest::input& in) {
		in.section("group 2", [](auto& row) {
			row.word("bases", "ACGT", 2, 5);
			row.space();
			row.fixed("amount", -10, 10, 2, 2);
		});
	};
	check_input("AGT -0.00", record, 0);
	check_input("AGT 1e0", record, 1, "group 2: line 1, column 5 (amount)");
	check_input("AGX 1.50", record, 1, "(bases)");
	check_input("AGT 1.5", record, 1, "(amount)");
	check_input("", [](auto& in) { in.integer("n", 9, 2); }, 70, "minimum exceeds maximum");
	const csitest::pattern tag(R"(ID\ [a-c]+)");
	const auto read_tag = [&](auto& in) {
		in.token("prefix", std::regex("x[0-9]"), 4);
		in.newline();
		in.line("identifier", tag);
		in.line("blank", "a*");
	};
	check_input("x2\nID cab\r\n\n", read_tag, 1, "line 2, column 7");
	const auto flexible_tag = [&](auto& in) {
		in.allow_crlf();
		read_tag(in);
	};
	check_input("x2\r\nID cab\r\n\r\n", flexible_tag, 0);
	check_input("x2\nID cab\r\n\n", flexible_tag, 0);
	check_input("x2\rID cab\n\n", flexible_tag, 1);
	check_input("x2\nID cab\r\r\n", flexible_tag, 1);
	check_input("x2\nID z\n\n", read_tag, 1, "line 2, column 1 (identifier)");
	check_input("x2\nID cab\nz", read_tag, 1, "line 3, column 1 (blank)");

}
