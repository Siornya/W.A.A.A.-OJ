#include "board.hpp"
#include "names.hpp"
#include <algorithm>
#include <deque>
#include <numeric>
#include <set>
#include <tuple>
#include <regex>
#include <ctime>
#include <iomanip>
#include <sstream>

namespace {
auto score(const Team &t) { return std::make_tuple(-t.solved, t.penalty, t.last); }
bool ordered(const Team &a, const Team &b) {
	if (score(a) != score(b))
		return score(a) < score(b);
	return a.nameOrder < b.nameOrder;
}
Json cellJson(const Cell &c) {
	return {{"wrong", c.wrong},
			{"minute", c.minute < 0 ? Json(nullptr) : Json(c.minute)},
			{"pending", c.pending}};
}
void solve(Team &t, const Cell &c) {
	++t.solved;
	t.penalty += c.minute + c.wrong * t.penaltyMinutes;
	t.last = std::max(t.last, c.minute);
}
void apply(Team &t, int problem, int minute, bool hidden, bool solved, bool penalty) {
	auto &c = t.cells[problem];
	if (c.minute >= 0)
		return;
	if (hidden)
		++c.pending;
	else if (solved) {
		c.minute = minute;
		solve(t, c);
	} else if (penalty)
		++c.wrong;
}
Json ranked(const std::vector<Team> &teams) {
	std::vector<size_t> order(teams.size());
	std::iota(order.begin(), order.end(), 0);
	std::sort(order.begin(), order.end(), [&](auto a, auto b) { return ordered(teams[a], teams[b]); });
	Json rows = Json::array();
	size_t place = 0;
	for (size_t i = 0; i < order.size(); ++i) {
		const auto &t = teams[order[i]];
		if (!i || score(t) != score(teams[order[i - 1]]))
			place = i + 1;
		Json cells = Json::object();
		for (auto &[p, c] : t.cells)
			cells[std::to_string(p)] = cellJson(c);
		rows.push_back({{"entry", t.id},
						{"place", place},
						{"name", t.name},
						{"solved", t.solved},
						{"penalty", t.penalty},
						{"last", t.last},
						{"cells", std::move(cells)}});
	}
	return rows;
}
void reveal(std::vector<Team> &teams, const Reveal &r) {
	auto &t = teams[r.team];
	t.cells[r.problem] = r.result;
	if (r.result.minute >= 0)
		solve(t, r.result);
}
// Contest API RELTIME is H:MM:SS[.fraction]. Preserve milliseconds for submission ordering.
Number relative(const std::string &text) {
	static const std::regex format(R"(^(-?)([0-9]{1,8}):([0-5][0-9]):([0-5][0-9])(?:\.([0-9]+))?$)");
	std::smatch m;
	if (!std::regex_match(text, m, format))
		throw std::runtime_error("无效的比赛相对时间");
	const auto ms = ((std::stoll(m[2]) * 60 + std::stoi(m[3])) * 60 + std::stoi(m[4])) * 1000 +
					std::stoi((m[5].str() + "000").substr(0, 3));
	return m[1] == "-" ? -ms : ms;
}
Number timestamp(const std::string &text) {
	static const std::regex format(
		R"(^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?(Z|([+-])(\d{2})(?::?(\d{2}))?)$)");
	std::smatch m;
	if (!std::regex_match(text, m, format))
		throw std::runtime_error("无效的比赛开始时间");
	std::tm value{};
	std::istringstream in(m[1].str());
	in >> std::get_time(&value, "%Y-%m-%dT%H:%M:%S");
	if (in.fail())
		throw std::runtime_error("无效的比赛开始时间");
	int offset = 0;
	if (m[3].matched)
		offset = (std::stoi(m[4]) * 60 + (m[5].matched ? std::stoi(m[5]) : 0)) * 60 * (m[3] == "+" ? 1 : -1);
	return timegm(&value) - offset;
}
bool idLess(const std::string &a, const std::string &b) {
	// Decimal OJ ids order by creation number, including submissions in the same second.
	auto numeric = [](const auto &s) {
		return !s.empty() && s.find_first_not_of("0123456789") == std::string::npos;
	};
	const bool an = numeric(a), bn = numeric(b);
	if (an != bn)
		return an;
	if (an && a.size() != b.size())
		return a.size() < b.size();
	return a < b;
}
} // namespace

Board::Board(const ContestData &source, Number now) {
	const auto &event = source.contest;
	if (event.value("scoreboard_type", std::string("pass-fail")) != "pass-fail")
		throw std::runtime_error("展示服务支持 ICPC pass-fail 计分");
	title = event.at("name").get<std::string>();
	queue = publicRows = Json::array();
	const auto &state = source.state;
	const auto started = state.value("started", Json(nullptr));
	if (started.is_null() && event.value("start_time", Json(nullptr)).is_null()) {
		phase = "before";
		return;
	}
	start = timestamp((started.is_null() ? event.at("start_time") : started).get<std::string>());
	const auto duration = relative(event.at("duration").get<std::string>());
	end = start + duration / 1000;
	const auto freeze = event.value("scoreboard_freeze_duration", Json(nullptr));
	const Number cutoff = duration - (freeze.is_null() ? 0 : relative(freeze.get<std::string>()));
	const bool ended = !state.value("ended", Json(nullptr)).is_null();
	const bool held = cutoff < duration && state.value("thawed", Json(nullptr)).is_null() &&
					  (!state.value("frozen", Json(nullptr)).is_null() || (now - start) * 1000 >= cutoff);
	phase = started.is_null() ? "before" : held ? "frozen" : ended ? "finished" : "live";
	if (phase == "before")
		return;
	if (cutoff < duration && start + cutoff / 1000 > now)
		nextChange = start + cutoff / 1000;

	auto ps = source.problems;
	std::sort(ps.begin(), ps.end(),
			  [](const Json &a, const Json &b) { return a.at("ordinal") < b.at("ordinal"); });
	std::map<std::string, int> position;
	for (const auto &p : ps)
		position.emplace(p.at("id").get<std::string>(), problems++);
	for (const auto &t : source.teams) {
		if (t.value("hidden", false))
			continue;
		frozen.push_back({t.at("id").get<std::string>(), t.at("name").get<std::string>(), {}});
		frozen.back().penaltyMinutes = event.value("penalty_time", 20);
	}
	NameOrder names;
	std::sort(frozen.begin(), frozen.end(), [&](const Team &a, const Team &b) {
		const auto order = names.compare(a.name, b.name);
		return order ? order < 0 : idLess(a.id, b.id);
	});
	std::map<std::string, size_t> index;
	for (size_t i = 0; i < frozen.size(); ++i) {
		frozen[i].nameOrder = i;
		index.emplace(frozen[i].id, i);
	}
	final = frozen;
	std::map<std::string, Json> types;
	for (const auto &type : source.types)
		types[type.at("id").get<std::string>()] = type;
	std::map<std::string, const Json *> latest;
	for (const auto &j : source.judgements) {
		auto &old = latest[j.at("submission_id").get<std::string>()];
		if (!old || relative(j.at("start_contest_time").get<std::string>()) >=
						relative(old->at("start_contest_time").get<std::string>()))
			old = &j;
	}
	struct Run {
		Number time;
		std::string id;
		size_t team;
		int problem;
	};
	std::vector<Run> runs;
	for (const auto &j : source.submissions) {
		const auto team = index.find(j.at("team_id").get<std::string>());
		const auto p = position.find(j.at("problem_id").get<std::string>());
		if (team == index.end() || p == position.end())
			continue;
		const auto ms = relative(j.at("contest_time").get<std::string>());
		const auto arrival = start + (ms + 999) / 1000;
		if (ms >= 0 && ms < duration && arrival > now) {
			if (!nextChange || arrival < nextChange)
				nextChange = arrival;
			continue;
		}
		if (ms >= 0 && ms < duration)
			runs.push_back({ms, j.at("id").get<std::string>(), team->second, p->second});
	}
	std::sort(runs.begin(), runs.end(), [](const Run &a, const Run &b) {
		return a.time == b.time ? idLess(a.id, b.id) : a.time < b.time;
	});
	bool waiting = false;
	std::deque<Json> recent;
	for (const auto &r : runs) {
		auto found = latest.find(r.id);
		const Json typeId =
			found == latest.end() ? Json(nullptr) : found->second->value("judgement_type_id", Json(nullptr));
		const auto type = typeId.is_string() ? types.find(typeId.get<std::string>()) : types.end();
		const bool pending = type == types.end(), postFreeze = r.time >= cutoff;
		const bool solved = !pending && type->second.at("solved").get<bool>(),
				   penalty = !pending && type->second.at("penalty").get<bool>();
		waiting |= pending;
		const int minute = static_cast<int>(r.time / 60000);
		apply(final[r.team], r.problem, minute, pending, solved, penalty);
		apply(frozen[r.team], r.problem, minute, pending || postFreeze, solved, penalty);
		recent.push_back({{"id", r.id},
						  {"team", frozen[r.team].name},
						  {"problem", r.problem},
						  {"minute", minute},
						  {"result", pending || (held && postFreeze) ? Json("待判") : typeId}});
		if (recent.size() > 20)
			recent.pop_front();
	}
	for (auto it = recent.rbegin(); it != recent.rend() && queue.size() < 20; ++it)
		queue.push_back(std::move(*it));
	publicRows = ranked(held ? frozen : final);
	if (waiting && phase == "finished")
		phase = "judging";
	if (!ended || waiting || cutoff == duration)
		return;
	auto teams = frozen;
	auto compare = [&](size_t a, size_t b) { return ordered(teams[a], teams[b]); };
	std::set<size_t, decltype(compare)> unresolved(compare);
	std::vector<std::vector<int>> todo(teams.size());
	for (size_t i = 0; i < teams.size(); ++i) {
		for (auto it = teams[i].cells.rbegin(); it != teams[i].cells.rend(); ++it)
			if (it->second.pending)
				todo[i].push_back(it->first);
		if (!todo[i].empty())
			unresolved.insert(i);
	}
	while (!unresolved.empty()) {
		auto lowest = std::prev(unresolved.end());
		const auto i = *lowest;
		unresolved.erase(lowest);
		const int p = todo[i].back();
		todo[i].pop_back();
		steps.push_back({i, p, final[i].cells.at(p)});
		reveal(teams, steps.back());
		if (!todo[i].empty())
			unresolved.insert(i);
	}
	if (!steps.empty())
		signature = Json::array({ranked(frozen), ranked(final)}).dump();
}
Json Board::frame(size_t count) const {
	if (count > steps.size())
		throw std::out_of_range("揭晓进度越界");
	auto teams = frozen;
	for (size_t i = 0; i < count; ++i)
		reveal(teams, steps[i]);
	Json focus = nullptr;
	if (count) {
		const auto &r = steps[count - 1];
		focus = {{"team", teams[r.team].id}, {"problem", r.problem}, {"solved", r.result.minute >= 0}};
	}
	return {{"rows", ranked(teams)}, {"focus", focus}};
}
