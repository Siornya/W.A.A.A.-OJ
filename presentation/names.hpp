#pragma once
#include <stdexcept>
#include <string>

#ifdef __APPLE__
#include <CoreFoundation/CoreFoundation.h>
class NameOrder {
	CFLocaleRef locale = CFLocaleCreate(nullptr, CFSTR("zh"));
	static CFStringRef string(const std::string &s) {
		return CFStringCreateWithBytes(nullptr, reinterpret_cast<const UInt8 *>(s.data()), s.size(),
									   kCFStringEncodingUTF8, false);
	}

public:
	~NameOrder() { CFRelease(locale); }
	int compare(const std::string &left, const std::string &right) const {
		auto a = string(left), b = string(right);
		int result = a && b ? CFStringCompareWithOptionsAndLocale(a, b, CFRangeMake(0, CFStringGetLength(a)),
																  0, locale)
							: left.compare(right);
		if (a)
			CFRelease(a);
		if (b)
			CFRelease(b);
		return result;
	}
};
#else
#include <unicode/ucol.h>
class NameOrder {
	UCollator *collator;

public:
	NameOrder() {
		UErrorCode error = U_ZERO_ERROR;
		collator = ucol_open("zh", &error);
		if (U_FAILURE(error))
			throw std::runtime_error("无法载入中文队名排序");
	}
	~NameOrder() { ucol_close(collator); }
	int compare(const std::string &a, const std::string &b) const {
		UErrorCode error = U_ZERO_ERROR;
		auto result = ucol_strcollUTF8(collator, a.data(), a.size(), b.data(), b.size(), &error);
		return U_FAILURE(error) ? a.compare(b) : result;
	}
};
#endif
