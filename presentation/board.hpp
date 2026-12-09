#pragma once
#include "contest-api.hpp"
#include <cstdint>
#include <nlohmann/json.hpp>
#include <map>
#include <vector>

using Json = nlohmann::json;
using Number = int64_t;

struct Cell {
	int wrong = 0, minute = -1, pending = 0;
};
struct Team {
	std::string id;
	std::string name;
	std::map<int, Cell> cells;
	int solved = 0, penalty = 0, last = 0;
	int penaltyMinutes = 20;
	size_t nameOrder = 0;
};
struct Reveal {
	size_t team;
	int problem;
	Cell result;
};
struct Board {
	Number start = 0, end = 0, nextChange = 0;
	std::string title, phase, signature;
	int problems = 0;
	std::vector<Team> frozen, final;
	std::vector<Reveal> steps;
	Json publicRows, queue;
	Board(const ContestData &source, Number now);
	Json frame(size_t count) const;
};
