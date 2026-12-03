#include "scoring.hpp"
#include <algorithm>
#include <cmath>
#include <map>
#include <set>
#include <stdexcept>
#include <yaml-cpp/yaml.h>

namespace waaa {
using Json = nlohmann::json;

const char* details_name(Details details) {
	switch (details) {
	case Details::none:
		return "none";
	case Details::first_failure:
		return "first-failure";
	default:
		return "all";
	}
}

static void keys(const YAML::Node& map, std::set<std::string> allowed) {
	if (!map.IsMap())
		throw std::invalid_argument("expected a YAML mapping");
	for (const auto& entry : map) {
		auto key = entry.first.as<std::string>();
		if (!allowed.erase(key))
			throw std::invalid_argument("unknown or duplicate YAML key: " + key);
	}
}

static double positive(const YAML::Node& node) {
	double n = node.as<double>();
	if (!std::isfinite(n) || n <= 0 || n > 1e12)
		throw std::invalid_argument("invalid scoring range");
	return n;
}

std::string Policy::group_for(const std::string& id) const {
	auto it = case_groups.find(id);
	return it == case_groups.end() ? std::string{} : it->second;
}

static std::string context_name(const YAML::Node& node, const std::string& field) {
	if (!node.IsScalar() || node.Scalar().empty() || node.Scalar().size() > 128 ||
		std::any_of(node.Scalar().begin(), node.Scalar().end(), [](unsigned char c) { return c < 32 || c == 127; }))
		throw std::invalid_argument(field + " must be a name of 1–128 bytes without control characters");
	return node.Scalar();
}

Policy Policy::load(const std::filesystem::path& file, const Json& cases) {
	if (std::filesystem::file_size(file) > 65536)
		throw std::invalid_argument("policy exceeds 64 KiB");
	auto root = YAML::LoadFile(file.string());
	keys(root, {"evaluation", "scoring", "feedback"});
	auto evaluation = root["evaluation"];
	keys(evaluation, {"stop", "testset", "groups"});
	std::string stop = evaluation["stop"].as<std::string>();
	if (stop != "first-failure" && stop != "never")
		throw std::invalid_argument("invalid evaluation.stop");
	Policy policy;
	policy.stop_on_failure = stop == "first-failure";
	if (auto name = evaluation["testset"])
		policy.testset = context_name(name, "evaluation.testset");
	auto assign_cases = [&](const YAML::Node& list, const std::string& name) {
		std::vector<std::string> ids;
		if (list.IsScalar() && list.Scalar() == "*") {
			for (const auto& member : cases.items()) ids.push_back(member.key());
		} else {
			if (!list.IsSequence()) throw std::invalid_argument("expected case list for group: " + name);
			ids = list.as<std::vector<std::string>>();
		}
		if (ids.empty()) throw std::invalid_argument("empty group: " + name);
		for (const auto& id : ids) {
			if (!cases.contains(id)) throw std::invalid_argument("unknown case in group " + name + ": " + id);
			if (!policy.case_groups.emplace(id, name).second)
				throw std::invalid_argument("case assigned more than once: " + id);
		}
		return ids;
	};
	if (const auto groups = evaluation["groups"]) {
		if (root["scoring"]) throw std::invalid_argument("use scoring.groups to name groups on a scored problem");
		if (!groups.IsMap()) throw std::invalid_argument("evaluation.groups must map names to cases");
		std::set<std::string> names;
		for (const auto& entry : groups) {
			auto name = context_name(entry.first, "evaluation.groups");
			if (!names.insert(name).second) throw std::invalid_argument("duplicate group name: " + name);
			assign_cases(entry.second, name);
		}
	}
	if (auto feedback = root["feedback"]) {
		keys(feedback, {"showDetails", "showFailedCase", "showPerformance", "showCases"});
		if (auto show = feedback["showPerformance"]) policy.show_performance = show.as<bool>();
		if (auto details = feedback["showDetails"]) {
			const auto text = details.as<std::string>();
			if (text == "none") policy.show_details = Details::none;
			else if (text == "first-failure") policy.show_details = Details::first_failure;
			else if (text == "all") policy.show_details = Details::all;
			else throw std::invalid_argument("feedback.showDetails must be none, first-failure or all");
		} else {
			// Legacy spelling: showCases/showFailedCase still parse, but new policies use showDetails.
			const auto cases = feedback["showCases"];
			const auto failed = feedback["showFailedCase"];
			const bool show_cases = cases ? cases.as<bool>() : true;
			const bool show_failed = failed ? failed.as<bool>() : false;
			policy.show_details =
				show_cases ? Details::all : (show_failed ? Details::first_failure : Details::none);
		}
	}
	auto scoring = root["scoring"];
	if (!scoring)
		return policy;
	if (policy.stop_on_failure)
		throw std::invalid_argument("scored evaluation must run all cases");
	keys(scoring, {"rawMaximum", "groups"});
	if (scoring["rawMaximum"])
		policy.raw_maximum = positive(scoring["rawMaximum"]);
	auto groups = scoring["groups"];
	if (!groups.IsSequence() || !groups.size())
		throw std::invalid_argument("expected scoring groups");
	std::set<std::string> group_ids;
	for (const auto& item : groups) {
		keys(item, {"id", "points", "method", "cases", "requires"});
		Group group;
		group.id = context_name(item["id"], "scoring group id");
		group.maximum = positive(item["points"]);
		group.method = item["method"].as<std::string>();
		if (group.method != "mean" && group.method != "min" && group.method != "all")
			throw std::invalid_argument("invalid group method");
		group.cases = assign_cases(item["cases"], group.id);
		if (item["requires"])
			group.prerequisites = item["requires"].as<std::vector<std::string>>();
		for (const auto& id : group.prerequisites)
			if (!group_ids.count(id))
				throw std::invalid_argument("prerequisite must precede this group: " + id);
		if (!group_ids.insert(group.id).second)
			throw std::invalid_argument("duplicate group id: " + group.id);
		policy.groups.push_back(std::move(group));
	}
	if (policy.case_groups.size() != cases.size())
		throw std::invalid_argument("unscored cases");
	return policy;
}

Json Policy::score(const Json& results) const {
	std::map<std::string, double> completion;
	for (const auto& row : results) {
		const std::string verdict = row.at("verdict");
		if (verdict == "JE" || verdict == "SKIPPED")
			throw std::logic_error("incomplete evaluation");
		double ratio = verdict == "AC" ? 1 : 0;
		if (verdict == "POINTS") {
			ratio = row.at("checker").at("points").get<double>() / raw_maximum;
			if (!std::isfinite(ratio) || ratio < 0 || ratio > 1)
				throw std::invalid_argument("checker points outside configured range");
		}
		completion.emplace(row.at("id").get<std::string>(), ratio);
	}
	double total = 0, maximum = 0;
	std::set<std::string> fully_solved;
	Json scores = Json::array();
	for (const auto& group : groups) {
		double sum = 0, minimum = 1;
		for (const auto& id : group.cases) {
			double ratio = completion.at(id);
			sum += ratio;
			minimum = std::min(minimum, ratio);
		}
		double ratio = minimum;
		if (group.method == "mean")
			ratio = sum / group.cases.size();
		if (group.method == "all")
			ratio = minimum == 1 ? 1 : 0;
		bool eligible = std::all_of(group.prerequisites.begin(), group.prerequisites.end(),
									[&](const auto& id) { return fully_solved.count(id); });
		if (eligible && minimum == 1)
			fully_solved.insert(group.id);
		double earned = eligible ? ratio * group.maximum : 0;
		total += earned;
		maximum += group.maximum;
		scores.push_back(
			{{"id", group.id}, {"score", earned}, {"maximum", group.maximum}, {"eligible", eligible}});
	}
	return {{"score", total}, {"maximum", maximum}, {"groups", scores}};
}
} // namespace waaa
