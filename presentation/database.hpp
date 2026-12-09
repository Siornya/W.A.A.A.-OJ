#pragma once
#include <sqlite3.h>
#include <filesystem>
#include <stdexcept>
#include <string>

class Database {
	sqlite3 *db = nullptr;

public:
	Database(const std::filesystem::path &path, int flags) {
		if (sqlite3_open_v2(path.c_str(), &db, flags, nullptr) != SQLITE_OK) {
			std::string message = sqlite3_errmsg(db);
			sqlite3_close(db);
			throw std::runtime_error(message);
		}
		sqlite3_busy_timeout(db, 5000);
	}
	Database(const Database &) = delete;
	~Database() { sqlite3_close(db); }
	sqlite3 *handle() const { return db; }
	void exec(const char *sql) {
		if (sqlite3_exec(db, sql, nullptr, nullptr, nullptr) != SQLITE_OK)
			throw std::runtime_error(sqlite3_errmsg(db));
	}
};

class Statement {
	sqlite3_stmt *stmt = nullptr;
	void check(int code) const {
		if (code != SQLITE_OK)
			throw std::runtime_error(sqlite3_errstr(code));
	}

public:
	Statement(Database &db, const char *sql) {
		check(sqlite3_prepare_v2(db.handle(), sql, -1, &stmt, nullptr));
	}
	Statement(const Statement &) = delete;
	~Statement() { sqlite3_finalize(stmt); }
	void bind(int index, sqlite3_int64 n) { check(sqlite3_bind_int64(stmt, index, n)); }
	void bind(int index, const std::string &s) {
		check(sqlite3_bind_text(stmt, index, s.data(), static_cast<int>(s.size()), SQLITE_TRANSIENT));
	}
	bool next() {
		const int rc = sqlite3_step(stmt);
		if (rc == SQLITE_ROW)
			return true;
		if (rc != SQLITE_DONE)
			throw std::runtime_error(sqlite3_errmsg(sqlite3_db_handle(stmt)));
		return false;
	}
	sqlite3_int64 number(int i) const { return sqlite3_column_int64(stmt, i); }
	std::string text(int i) const {
		auto *s = reinterpret_cast<const char *>(sqlite3_column_text(stmt, i));
		return s ? std::string(s, sqlite3_column_bytes(stmt, i)) : "";
	}
};

class Transaction {
	Database &db;
	bool committed = false;

public:
	explicit Transaction(Database &db, bool writing = false) : db(db) {
		db.exec(writing ? "BEGIN IMMEDIATE" : "BEGIN");
	}
	~Transaction() {
		if (!committed)
			sqlite3_exec(db.handle(), "ROLLBACK", nullptr, nullptr, nullptr);
	}
	void commit() {
		db.exec("COMMIT");
		committed = true;
	}
};
