#include "contest-api.hpp"
#include <algorithm>
#include <cctype>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <stdexcept>
#include <tuple>
using Json = nlohmann::json;
namespace {
struct Reply {
	std::string body, revision, etag;
	long status = 0;
};
size_t receive(char *data, size_t size, size_t count, void *context) noexcept {
	const size_t bytes = size * count;
	auto &body = static_cast<Reply *>(context)->body;
	if (bytes > 128 * 1024 * 1024 - body.size())
		return 0;
	try {
		body.append(data, bytes);
		return bytes;
	} catch (...) {
		return 0;
	}
}
size_t header(char *data, size_t size, size_t count, void *context) noexcept {
	try {
		std::string line(data, size * count);
		const auto colon = line.find(':');
		if (colon != std::string::npos) {
			auto name = line.substr(0, colon);
			std::transform(name.begin(), name.end(), name.begin(),
						   [](unsigned char c) { return std::tolower(c); });
			auto value = line.substr(colon + 1);
			value.erase(0, value.find_first_not_of(" \t"));
			value.erase(value.find_last_not_of("\r\n \t") + 1);
			auto &reply = *static_cast<Reply *>(context);
			if (name == "etag")
				reply.etag = value;
			if (name == "x-contest-revision")
				reply.revision = value;
		}
		return size * count;
	} catch (...) {
		return 0;
	}
}
std::string urlPart(CURLU *url, CURLUPart part) {
	char *value = nullptr;
	if (curl_url_get(url, part, &value, 0) != CURLUE_OK)
		return {};
	std::string result = value;
	curl_free(value);
	return result;
}
void validateUrl(const std::string &address) {
	std::unique_ptr<CURLU, decltype(&curl_url_cleanup)> u(curl_url(), curl_url_cleanup);
	if (!u || curl_url_set(u.get(), CURLUPART_URL, address.c_str(), CURLU_DISALLOW_USER) != CURLUE_OK)
		throw std::runtime_error("Contest API 地址无效，请将凭据单独设置");
	auto scheme = urlPart(u.get(), CURLUPART_SCHEME), host = urlPart(u.get(), CURLUPART_HOST);
	if (!(scheme == "https" ||
		  (scheme == "http" && (host == "localhost" || host == "127.0.0.1" || host == "[::1]"))) ||
		!urlPart(u.get(), CURLUPART_QUERY).empty() || !urlPart(u.get(), CURLUPART_FRAGMENT).empty())
		throw std::runtime_error("请使用比赛的 HTTPS 地址，同机测试可使用回环 HTTP");
}
} // namespace
bool ContestData::operator==(const ContestData &b) const {
	return std::tie(contest, state, problems, teams, submissions, judgements, types) ==
		   std::tie(b.contest, b.state, b.problems, b.teams, b.submissions, b.judgements, b.types);
}
ContestApi::ContestApi(std::string address, std::string username, std::string passwd)
	: url(std::move(address)), user(std::move(username)), password(std::move(passwd)),
	  http(curl_easy_init(), curl_easy_cleanup) {
	if (!http)
		throw std::runtime_error("无法初始化 HTTP 客户端");
	while (!url.empty() && url.back() == '/')
		url.pop_back();
	validateUrl(url);
	if (user.empty() != password.empty())
		throw std::runtime_error("请同时设置 OJ_API_USER 和 OJ_API_PASSWORD");
	auto *h = http.get();
	curl_easy_setopt(h, CURLOPT_NOSIGNAL, 1L);
	curl_easy_setopt(h, CURLOPT_CONNECTTIMEOUT_MS, 3000L);
	curl_easy_setopt(h, CURLOPT_TIMEOUT_MS, 10000L);
	curl_easy_setopt(h, CURLOPT_WRITEFUNCTION, receive);
	curl_easy_setopt(h, CURLOPT_HEADERFUNCTION, header);
	curl_easy_setopt(h, CURLOPT_ACCEPT_ENCODING, "");
	if (const char *ca = std::getenv("OJ_API_CA_FILE"); ca && *ca)
		curl_easy_setopt(h, CURLOPT_CAINFO, ca);
	if (!user.empty()) {
		curl_easy_setopt(h, CURLOPT_HTTPAUTH, static_cast<long>(CURLAUTH_BASIC));
		curl_easy_setopt(h, CURLOPT_USERNAME, user.c_str());
		curl_easy_setopt(h, CURLOPT_PASSWORD, password.c_str());
	}
	refresh();
	worker = std::thread([this] {
		while (!stopping) {
			for (int i = 0; i < 10 && !stopping; ++i)
				std::this_thread::sleep_for(std::chrono::milliseconds(100));
			if (stopping)
				break;
			try {
				refresh();
			} catch (const std::exception &e) {
				std::lock_guard lock(mutex);
				if (error != e.what())
					std::cerr << "Contest API: " << e.what() << '\n';
				error = e.what();
			}
		}
	});
}
ContestApi::~ContestApi() {
	stopping = true;
	if (worker.joinable())
		worker.join();
}
std::shared_ptr<const ContestData> ContestApi::latest() {
	std::lock_guard lock(mutex);
	if (!error.empty())
		throw std::runtime_error(error);
	return current;
}
void ContestApi::refresh() {
	auto get = [&](const std::string &path, const std::string &etag = std::string{}) {
		Reply reply;
		std::unique_ptr<curl_slist, decltype(&curl_slist_free_all)> headers(
			etag.empty() ? nullptr : curl_slist_append(nullptr, ("If-None-Match: " + etag).c_str()),
			curl_slist_free_all);
		auto *h = http.get();
		auto address = url + path;
		curl_easy_setopt(h, CURLOPT_URL, address.c_str());
		curl_easy_setopt(h, CURLOPT_HTTPHEADER, headers.get());
		curl_easy_setopt(h, CURLOPT_WRITEDATA, &reply);
		curl_easy_setopt(h, CURLOPT_HEADERDATA, &reply);
		auto rc = curl_easy_perform(h);
		if (rc != CURLE_OK)
			throw std::runtime_error(std::string("连接比赛服务失败: ") + curl_easy_strerror(rc));
		curl_easy_getinfo(h, CURLINFO_RESPONSE_CODE, &reply.status);
		if (reply.status != 200 && !(reply.status == 304 && !etag.empty()))
			throw std::runtime_error("比赛 API " + (path.empty() ? "/" : path) + " 返回 " +
									 std::to_string(reply.status));
		return reply;
	};
	for (int attempt = 0; attempt < 3; ++attempt) {
		auto metadata = get("", tag);
		if (metadata.status == 304) {
			std::lock_guard lock(mutex);
			error.clear();
			return;
		}
		auto data = std::make_shared<ContestData>();
		data->contest = Json::parse(metadata.body);
		bool consistent = true;
		auto resource = [&](const char *path) {
			auto r = get(path);
			if (!metadata.revision.empty() && metadata.revision != r.revision)
				consistent = false;
			return Json::parse(r.body);
		};
		data->state = resource("/state");
		data->problems = resource("/problems");
		data->teams = resource("/teams");
		data->submissions = resource("/submissions");
		data->types = resource("/judgement-types");
		data->judgements = resource("/judgements");
		if (metadata.revision.empty() && resource("/state") != data->state)
			consistent = false;
		if (!consistent)
			continue;
		if (!data->contest.is_object() || !data->state.is_object() || !data->teams.is_array() ||
			!data->problems.is_array() || !data->submissions.is_array() || !data->types.is_array() ||
			!data->judgements.is_array())
			throw std::runtime_error("Contest API 返回的资源格式无效");
		std::lock_guard lock(mutex);
		if (!current || !(*current == *data))
			current = std::move(data);
		// Only an upstream advertising a whole-contest revision can skip the other resources.
		tag = metadata.revision.empty() ? "" : metadata.etag;
		error.clear();
		return;
	}
	throw std::runtime_error("上游比赛数据正在更新，下次刷新重试");
}
