#pragma once
#include <nlohmann/json.hpp>
#include <curl/curl.h>
#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <thread>

// Standard Contest API resources from one completed refresh, shared by all screens.
struct ContestData {
	nlohmann::json contest, state, problems, teams, submissions, judgements, types;
	bool operator==(const ContestData &other) const;
};
class ContestApi {
	std::string url, user, password, tag;
	std::unique_ptr<CURL, decltype(&curl_easy_cleanup)> http{nullptr, curl_easy_cleanup};
	std::mutex mutex;
	std::shared_ptr<const ContestData> current;
	std::string error;
	std::atomic<bool> stopping{false};
	std::thread worker;
	void refresh();

public:
	ContestApi(std::string url, std::string user, std::string password);
	~ContestApi();
	std::shared_ptr<const ContestData> latest();
};
