#include "board.hpp"
#include "database.hpp"
#include <httplib.h>
#include <algorithm>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <iostream>
#include <memory>
#include <optional>
#include <random>
#include <thread>
#include <mutex>
#include <regex>
#include <sys/stat.h>

namespace fs = std::filesystem;
using httplib::Request;
using httplib::Response;

namespace {
class HttpError : public std::runtime_error {
public:
	int status;
	HttpError(int status, const char *message) : std::runtime_error(message), status(status) {}
};

class Studio {
	ContestApi source;
	Database state;
	const std::string contest;
	std::shared_ptr<const ContestData> previous;
	const std::string epoch = std::to_string(std::random_device{}());
	size_t generation = 0;
	std::unique_ptr<Board> model;
	std::map<std::string, Number> seen;
	int cachedStep = -1;
	Json cachedFrame;
	std::mutex mutex;

	using Clock = std::chrono::steady_clock;
	std::optional<Clock::time_point> nextReveal;
	double speed = 1;
	Number automaticSteps = 0;
	std::condition_variable timerChanged;
	bool stopping = false;
	std::thread timer;

	void schedule(bool play) {
		if (play)
			nextReveal = Clock::now() + std::chrono::milliseconds(static_cast<int>(3000 / speed));
		else
			nextReveal.reset();
		timerChanged.notify_one();
	}

	void runTimer() {
		std::unique_lock lock(mutex);
		while (!stopping) {
			if (!nextReveal) {
				timerChanged.wait(lock);
				continue;
			}
			const auto deadline = *nextReveal;
			if (timerChanged.wait_until(lock, deadline) != std::cv_status::timeout)
				continue;
			if (stopping || nextReveal != deadline)
				continue;
			try {
				refresh(std::time(nullptr));
				if (!nextReveal)
					continue;
				Statement advance(state, "UPDATE api_playback SET step=step+1,rev=rev+1 "
										 "WHERE contest=? AND step<? RETURNING step");
				advance.bind(1, contest);
				advance.bind(2, static_cast<Number>(model->steps.size()));
				const bool advanced = advance.next();
				const bool more = advanced && advance.number(0) < static_cast<Number>(model->steps.size());
				if (advanced) {
					advance.next();
					++automaticSteps;
				}
				schedule(more);
			} catch (const std::exception &e) {
				schedule(false);
				std::cerr << "自动播放已暂停: " << e.what() << '\n';
			}
		}
	}

	void refresh(Number now) {
		std::shared_ptr<const ContestData> snapshot;
		try {
			snapshot = source.latest();
		} catch (const std::exception &) {
			schedule(false);
			throw HttpError(503, "比赛数据源连接中断，正在重连");
		}
		if (model && snapshot == previous && (!model->nextChange || now < model->nextChange))
			return;
		auto next = std::make_unique<Board>(*snapshot, now);
		// Changing a verdict invalidates an old reveal sequence, including after a restart.
		Statement reset(
			state, "UPDATE api_playback SET signature=?,step=0,rev=rev+1 WHERE contest=? AND signature<>?");
		reset.bind(1, next->signature);
		reset.bind(2, contest);
		reset.bind(3, next->signature);
		reset.next();
		if (sqlite3_changes(state.handle())) {
			schedule(false);
			automaticSteps = 0;
		}
		model = std::move(next);
		++generation;
		previous = std::move(snapshot);
		cachedStep = -1;
	}

	Json directorState(Number now, Number rev, Number step) {
		Json screens = Json::array();
		std::map<std::string, std::string> modes;
		Statement assigned(state, "SELECT name,mode FROM api_screens WHERE contest=? ORDER BY name");
		assigned.bind(1, contest);
		while (assigned.next())
			modes[assigned.text(0)] = assigned.text(1);
		for (auto it = seen.begin(); it != seen.end();) {
			if (it->second + 3600 < now)
				it = seen.erase(it);
			else {
				modes.try_emplace(it->first, "board");
				++it;
			}
		}
		for (const auto &[name, mode] : modes) {
			const auto found = seen.find(name);
			screens.push_back({{"name", name},
							   {"mode", mode},
							   {"online", found != seen.end() && found->second + 10 >= now}});
		}
		return {{"title", model->title},		{"revision", rev},	  {"step", step},
				{"total", model->steps.size()}, {"screens", screens}, {"phase", model->phase},
				{"playing", nextReveal.has_value()}, {"speed", speed}};
	}

public:
	Studio(const std::string &url, const fs::path &directory)
		: source(url, std::getenv("OJ_API_USER") ? std::getenv("OJ_API_USER") : "",
				 std::getenv("OJ_API_PASSWORD") ? std::getenv("OJ_API_PASSWORD") : ""),
		  state(directory / "presentation.sqlite", SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE), contest(url) {
		state.exec("PRAGMA journal_mode=WAL");
		state.exec("CREATE TABLE IF NOT EXISTS api_playback(contest TEXT PRIMARY KEY,signature TEXT NOT NULL "
				   "DEFAULT '',step INTEGER NOT NULL DEFAULT 0,rev INTEGER NOT NULL DEFAULT 0)");
		state.exec(
			"CREATE TABLE IF NOT EXISTS api_screens(contest TEXT NOT NULL,name TEXT NOT NULL,mode TEXT "
			"NOT NULL,PRIMARY KEY(contest,name))");
		Statement create(state, "INSERT OR IGNORE INTO api_playback(contest) VALUES(?)");
		create.bind(1, contest);
		create.next();
		refresh(std::time(nullptr));
		timer = std::thread(&Studio::runTimer, this);
	}
	~Studio() {
		{
			std::lock_guard lock(mutex);
			stopping = true;
			timerChanged.notify_one();
		}
		timer.join();
	}

	Json display(const std::string &name, const std::string &previous, std::string &etag) {
		std::lock_guard lock(mutex);
		const auto now = std::time(nullptr);
		refresh(now);
		seen[name] = now;
		Statement get(
			state,
			R"(SELECT coalesce((SELECT mode FROM api_screens WHERE contest=p.contest AND name=?),'board'),step
			FROM api_playback p WHERE contest=?)");
		get.bind(1, name);
		get.bind(2, contest);
		get.next();
		const auto mode = get.text(0);
		const int step = static_cast<int>(get.number(1));
		etag = "\"" + epoch + "." + std::to_string(generation) + "." + mode + "." +
			   std::to_string(mode == "clock"	  ? now
							  : mode == "resolve" ? step
												  : 0) +
			   "\"";
		if (etag == previous)
			return nullptr;
		Json result = {
			{"title", model->title}, {"mode", mode},	  {"phase", model->phase},			{"now", now},
			{"start", model->start}, {"end", model->end}, {"problemCount", model->problems}};
		if (mode == "clock")
			return result;
		if (mode == "queue") {
			result["queue"] = model->queue;
			return result;
		}
		if (mode == "resolve" && !model->steps.empty()) {
			if (cachedStep != step) {
				cachedFrame = model->frame(step);
				cachedStep = step;
			}
			result.update(cachedFrame);
			result["step"] = step;
			result["total"] = model->steps.size();
		} else
			result["rows"] = model->publicRows;
		return result;
	}
	Json director(const Json *command = nullptr) {
		std::lock_guard lock(mutex);
		const auto now = std::time(nullptr);
		refresh(now);
		Transaction snapshot(state, command != nullptr);
		Statement current(state, "SELECT rev,step FROM api_playback WHERE contest=?");
		current.bind(1, contest);
		current.next();
		auto rev = current.number(0), step = current.number(1);
		if (command) {
			if (!command->is_object() || !command->contains("revision") ||
				!command->at("revision").is_number_integer())
				throw HttpError(400, "导播指令格式错误");
			const auto op = command->value("op", std::string{});
			const Number requested = command->at("revision").get<Number>();
			// A timer tick may race a pause or speed change. Other operator commands still conflict.
			const Number oldest = (op == "pause" || op == "speed") ? rev - automaticSteps : rev;
			if (requested < oldest || requested > rev)
				throw HttpError(409, "进度已变化，请按最新状态操作");
			bool play = nextReveal.has_value();
			double rate = speed;
			if (op == "assign") {
				const auto name = command->at("screen").get<std::string>(),
						   mode = command->at("mode").get<std::string>();
				if (!seen.count(name) || seen.at(name) + 10 < now)
					throw HttpError(409, "屏幕当前离线");
				if (mode != "board" && mode != "clock" && mode != "queue" && mode != "resolve")
					throw HttpError(400, "无此画面");
				Statement assign(state, "INSERT INTO api_screens VALUES(?,?,?) ON CONFLICT(contest,name) DO "
										"UPDATE SET mode=excluded.mode");
				assign.bind(1, contest);
				assign.bind(2, name);
				assign.bind(3, mode);
				assign.next();
			} else if (op == "seek") {
				if (!command->contains("step") || !command->at("step").is_number_integer())
					throw HttpError(400, "无效的揭晓步数");
				step = command->at("step").get<Number>();
				if (model->steps.empty() || step < 0 || static_cast<size_t>(step) > model->steps.size())
					throw HttpError(409, "当前无法揭晓该步");
				play = false;
			} else if (op == "play") {
				if (static_cast<size_t>(step) >= model->steps.size())
					throw HttpError(409, "当前没有可揭晓的题目");
				play = true;
			} else if (op == "pause") {
				play = false;
			} else if (op == "speed") {
				rate = command->at("speed").get<double>();
				if (rate != 0.5 && rate != 1 && rate != 2 && rate != 4)
					throw HttpError(400, "无效的播放速度");
			} else
				throw HttpError(400, "未知导播指令");
			Statement update(state, "UPDATE api_playback SET step=?,rev=rev+1 WHERE contest=?");
			update.bind(1, step);
			update.bind(2, contest);
			update.next();
			++rev;
			snapshot.commit();
			automaticSteps = 0;
			if (op != "assign") {
				speed = rate;
				schedule(play);
			}
		} else
			snapshot.commit();
		return directorState(now, rev, step);
	}
};

int positive(const std::string &text) {
	int n = 0;
	auto result = std::from_chars(text.data(), text.data() + text.size(), n);
	if (result.ec != std::errc{} || result.ptr != text.data() + text.size() || n <= 0)
		throw std::runtime_error("需要正整数");
	return n;
}
std::string credential(const char *variable, const char *name) {
	const char *password = std::getenv(variable);
	if (!password || !*password)
		throw std::runtime_error(std::string("缺少环境变量 ") + variable);
	return httplib::make_basic_authentication_header(name, password).second;
}
bool equalCredential(const std::string &a, const std::string &b) {
	if (a.size() != b.size())
		return false;
	unsigned diff = 0;
	for (size_t i = 0; i < a.size(); ++i)
		diff |= static_cast<unsigned char>(a[i] ^ b[i]);
	return diff == 0;
}
} // namespace

int main(int argc, char **argv) try {
	if (argc < 4 || argc > 5)
		throw std::runtime_error("用法: oj-presentation Contest-API比赛URL 本机状态目录 dist目录 [监听端口]");
	umask(0077);
	const auto screenKey = credential("OJ_SCREEN_PASSWORD", "screen");
	const auto directorKey = credential("OJ_DIRECTOR_PASSWORD", "director");
	if (std::string(std::getenv("OJ_SCREEN_PASSWORD")) == std::getenv("OJ_DIRECTOR_PASSWORD"))
		throw std::runtime_error("请分别设置投屏和导播密码");
	const auto assets = fs::absolute(argv[3]);
	const auto html = (assets / "presentation.html").string();
	int port = argc == 5 ? (std::string(argv[4]) == "0" ? 0 : positive(argv[4])) : 18110;
	if (port > 65535 || !fs::is_regular_file(html))
		throw std::runtime_error("请检查端口并先构建 Vue 页面");
	fs::create_directories(argv[2]);
	std::string upstream = argv[1];
	while (!upstream.empty() && upstream.back() == '/')
		upstream.pop_back();
	if (curl_global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK)
		throw std::runtime_error("无法初始化 libcurl");
	Studio studio(upstream, argv[2]);
	httplib::Server server;
	server.set_payload_max_length(4096);
	server.set_default_headers(
		{{"Cache-Control", "no-store"},
		 {"X-Content-Type-Options", "nosniff"},
		 {"Referrer-Policy", "no-referrer"},
		 {"Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'"}});
	auto authorize = [&](const Request &req, Response &res, bool director) {
		const auto h = req.get_header_value("Authorization");
		if (equalCredential(h, directorKey) || (!director && equalCredential(h, screenKey)))
			return true;
		res.status = equalCredential(h, screenKey) ? 403 : 401;
		if (res.status == 401)
			res.set_header("WWW-Authenticate",
						   director ? "Basic realm=\"Contest director\"" : "Basic realm=\"Contest display\"");
		return false;
	};
	server.set_exception_handler([](const Request &, Response &res, std::exception_ptr error) {
		try {
			std::rethrow_exception(error);
		} catch (const HttpError &e) {
			res.status = e.status;
			res.set_content(e.what(), "text/plain; charset=utf-8");
		} catch (const Json::exception &) {
			res.status = 400;
			res.set_content("无效的 JSON 指令", "text/plain; charset=utf-8");
		} catch (const std::exception &e) {
			std::cerr << e.what() << '\n';
			res.status = 500;
			res.set_content("无法读取比赛状态", "text/plain; charset=utf-8");
		}
	});
	if (!server.set_mount_point("/assets", (assets / "assets").string()))
		throw std::runtime_error("找不到前端资源");
	server.Get("/director", [&](const Request &req, Response &res) {
		if (authorize(req, res, true))
			res.set_file_content(html, "text/html; charset=utf-8");
	});
	server.Get(R"(/screen/[A-Za-z0-9_-]{1,48})", [&](const Request &req, Response &res) {
		if (authorize(req, res, false))
			res.set_file_content(html, "text/html; charset=utf-8");
	});
	server.Get(R"(/api/screen/([A-Za-z0-9_-]{1,48}))", [&](const Request &req, Response &res) {
		if (!authorize(req, res, false))
			return;
		std::string etag;
		auto frame = studio.display(req.matches[1].str(), req.get_header_value("If-None-Match"), etag);
		res.set_header("ETag", etag);
		if (frame.is_null())
			res.status = 304;
		else
			res.set_content(frame.dump(), "application/json");
	});
	server.Get("/api/director", [&](const Request &req, Response &res) {
		if (authorize(req, res, true))
			res.set_content(studio.director().dump(), "application/json");
	});
	server.Post("/api/director", [&](const Request &req, Response &res) {
		if (!authorize(req, res, true))
			return;
		// Cross-origin forms cannot set this header. The service never enables cross-origin requests.
		if (req.get_header_value("X-Presentation-Command") != "1")
			throw HttpError(403, "请从导播台操作");
		auto cmd = Json::parse(req.body);
		res.set_content(studio.director(&cmd).dump(), "application/json");
	});
	if (port == 0)
		port = server.bind_to_any_port("127.0.0.1");
	else if (!server.bind_to_port("127.0.0.1", port))
		throw std::runtime_error("无法监听端口");
	if (port <= 0)
		throw std::runtime_error("无法监听端口");
	std::cout << "Contest presentation http://127.0.0.1:" << port << std::endl;
	if (!server.listen_after_bind())
		throw std::runtime_error("展示服务异常退出");
} catch (const std::exception &e) {
	std::cerr << e.what() << '\n';
	return 1;
}
