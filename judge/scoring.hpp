#pragma once

#include <filesystem>
#include <map>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>

namespace waaa {
struct Group {
	std::string id;
	std::string method;
	double maximum;
	std::vector<std::string> cases;
	std::vector<std::string> prerequisites;
};

enum class Details { none, first_failure, all };
// The public spelling written to results and publish snapshots.
const char* details_name(Details details);

struct Policy {
	std::string testset;
	bool stop_on_failure = true;
	Details show_details = Details::all;
	bool show_performance = false;
	double raw_maximum = 1;
	std::vector<Group> groups;
	std::map<std::string, std::string> case_groups;
	std::string group_for(const std::string& id) const;
	static Policy load(const std::filesystem::path& file, const nlohmann::json& cases);
	nlohmann::json score(const nlohmann::json& results) const;
};
} // namespace waaa
