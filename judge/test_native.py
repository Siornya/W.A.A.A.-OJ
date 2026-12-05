"""Linux integration tests. Requires an installed isolate and a running isolate.service."""
import os
import json
from pathlib import Path
import subprocess
import sys
import sqlite3
import tempfile
import unittest

BINARY = Path(sys.argv.pop(1)).resolve()
ROOT = Path(__file__).resolve().parents[1]


class JudgeTests(unittest.TestCase):
	def setUp(self):
		temp = tempfile.TemporaryDirectory()
		self.addCleanup(temp.cleanup)
		self.work = Path(temp.name)

	def write(self, name, value):
		path = self.work / name
		path.write_text(value)
		return str(path)

	def builtin(self, kind):
		return self.write("checker.cpp", '#include "csitest/builtin.hpp"\n'
			f'int main(int argc, char** argv) {{ return csitest::check_builtin(argc, argv, "{kind}"); }}')

	def execute(self, request, expected_je=False):
		root = self.work / "results"
		manifest = self.write("job.json", json.dumps(request))
		run = subprocess.run([BINARY, manifest, root], capture_output=True, text=True, timeout=150)
		report = json.loads(run.stdout)
		if report.get("verdict") == "JE" and not expected_je:
			logs = [(str(p.relative_to(root)), p.read_bytes()[:1024])
				for p in root.rglob("*") if p.is_file() and p.name in {"stderr", "init.err", "meta"}]
			self.fail(f"unexpected JE: {report}, logs: {logs}")
		return report

	def test_selftest(self):
		request = {
			"mode": "selftest", "language": "c", "time": 1, "memory": 128,
			"source": self.write("prog.c", '#include <stdio.h>\nint main(){int n; scanf("%d",&n); printf("%d",n*n); }'),
			"input": self.write("input", "9\n"),
		}
		report = self.execute(request)
		self.assertEqual(report["verdict"], "OK", report)
		self.assertEqual((self.work / "results" / report["outputFile"]).read_bytes(), b"81")
		self.assertGreaterEqual(report["run"]["memoryKiB"], 0)

	def test_batch_first_failure(self):
		request = {
			"mode": "batch", "language": "cpp", "time": 1, "memory": 128,
			"source": self.write("prog.cpp", '#include <iostream>\nint main(){std::cout << "yes";}'),
			"checker": self.builtin("yesno"),
			"cases": {k: {"input": self.write(k + ".in", ""), "answer": self.write(k + ".ans", ans)}
				for k, ans in [("c", "YES"), ("a", "YES"), ("b", "NO")]},
		}
		report = self.execute(request)
		self.assertEqual(report["verdict"], "WA", report)
		self.assertNotIn("failedCase",report)
		self.assertNotIn("showPerformance", report)
		self.assertEqual([(p["id"], p["verdict"]) for p in report["cases"]],
			[("a", "AC"), ("b", "WA"), ("c", "SKIPPED")])


	def test_numeric_order_and_legacy_performance_flag(self):
		request = {
			"mode": "batch", "language": "c", "time": 1, "memory": 64,
			"source": self.write("s.c", "int main(){}"),
			"checker": self.builtin("lcmp"), "caseOrder": ["2","10"],
			"cases": {k: {"input": self.write(k+".in",""), "answer": self.write(k+".ans","1")} for k in ["10","2"]},
			"policy": self.write("policy.yaml","evaluation:\n    stop: first-failure\nfeedback:\n    showPerformance: false")
		}
		report = self.execute(request)
		self.assertNotIn("showPerformance", report)
		self.assertEqual([(p["id"],p["verdict"]) for p in report["cases"]],[("2","WA"),("10","SKIPPED")])
		self.assertGreaterEqual(report["cases"][0]["run"]["cpuSeconds"], 0)
		self.assertGreaterEqual(report["cases"][0]["run"]["memoryKiB"], 0)

	def test_case_groups_and_visibility_flag(self):
		request = {
			"mode": "batch", "language": "c", "time": 1, "memory": 64,
			"source": self.write("g.c", '#include <stdio.h>\nint main(){int x;scanf("%d",&x);printf("%d",x);}'),
			"checker": self.builtin("lcmp"),
			"cases": {k: {"input": self.write("g" + k + ".in", k), "answer": self.write("g" + k + ".ans", k)}
				for k in ["1", "2"]},
			"policy": self.write("policy.yaml",
				"evaluation:\n    stop: never\n    groups:\n        small: [1]\n        large: [2]\n"
				"feedback:\n    showDetails: none")
		}
		report = self.execute(request)
		self.assertEqual(report["verdict"], "AC", report)
		self.assertEqual(report["showDetails"], "none")
		self.assertEqual([(p["id"], p["group"]) for p in report["cases"]],
			[("1", "small"), ("2", "large")])
		(self.work / "results").rename(self.work / "hidden")
		request["policy"] = self.write("policy.yaml",
			"evaluation:\n    stop: never\n    groups:\n        small: [1]\n        large: [2]\n")
		report = self.execute(request)
		self.assertEqual(report["showDetails"], "none")
		self.assertEqual([p["group"] for p in report["cases"]], ["small", "large"])
		(self.work / "results").rename(self.work / "no-feedback")
		request["policy"] = self.write("policy.yaml",
			"evaluation: {stop: never}\nfeedback: {showCases: true, showFailedCase: true}")
		self.assertEqual(self.execute(request)["showDetails"], "none")

	def test_timeout_feedback_uses_case_id(self):
		request = {
			"mode": "batch", "language": "c", "time": 0.2, "memory": 64,
			"source": self.write("s.c", '#include <stdio.h>\nint main(){if(getchar()==55){for(;;){}} puts("ok");}'),
			"checker": self.builtin("lcmp"),
			"cases": {key: {"input": self.write(key + ".in", key), "answer": self.write(key + ".ans", "ok")}
				for key in ["2", "7", "8"]},
		}
		for details in ["none", "first-failure", "all"]:
			with self.subTest(details=details):
				request["policy"] = self.write("policy.yaml",
					"evaluation:\n    stop: first-failure\nfeedback:\n    showDetails: " + details)
				report = self.execute(request)
				self.assertEqual(report["verdict"], "TLE")
				self.assertEqual(report["showDetails"], details)
				if details == "first-failure":
					self.assertEqual(report["failedCase"], "7")
				else:
					self.assertNotIn("failedCase", report)
				(self.work / "results").rename(self.work / details)

	def test_interactive(self):
		interactor = r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::interact(argc, argv, [](auto& input, auto& reply, auto& send, auto&, auto& trace) {
		send << input.token("input") << std::endl;
		trace << reply.integer("double", 0, 100);
		return csitest::decision::ac();
	});
}'''
		request = {"mode":"batch","language":"c","time":1,"memory":128,
			"source":self.write("s.c",'#include <stdio.h>\nint main(){int x;if(scanf("%d",&x)==1)printf("%d",2*x);}'),
			"interactor":self.write("i.cpp",interactor),"checker":self.builtin("lcmp"),
			"cases":{"1":{"input":self.write("i","21"),"answer":self.write("a","42")}}}
		report = self.execute(request)
		self.assertEqual(report["verdict"],"AC",report)
		self.assertEqual((self.work/"results/case-0/contestant.stdout").read_bytes(),b"42")

	def test_named_sources(self):
		programs = {
			"cpp": [("solve.cc", '#include "util.hpp"\n#include <cstdio>\nint main(){printf("%d",value());}'), ("util.hpp", "int value();"), ("util.cpp", "int value(){return 42;}")],
			"c": [("solve.c", '#include "util.h"\n#include <stdio.h>\nint main(){printf("%d",value());}'), ("util.h", "int value(void);"), ("util.c", "int value(void){return 42;}")],
			"python3": [("solve.py", "from util import value\nprint(value,end='')"), ("util.py", "value=42")],
			"java": [("Solve.java", "public class Solve {public static void main(String[] a){System.out.print(Util.value);}}"), ("Util.java", "class Util {static int value=42;}")],
			"kotlin": [("solve.kt", "fun main(){ print(value) }"), ("util.kt", "val value=42")],
		}
		for lang, sources in programs.items():
			with self.subTest(lang=lang):
				files = [{"name": name, "path": self.write(name, code)} for name,code in sources]
				report = self.execute({"mode":"selftest","language":lang,"time":3,"memory":256,"files":files,"input":self.write("input","")})
				dir = (self.work/"results").rename(self.work/lang)
				self.assertEqual(report["verdict"], "OK", report)
				self.assertEqual((dir/report["outputFile"]).read_bytes(), b"42")

	def test_answer_program(self):
		request={"mode":"batch","answerProgram":True,"language":"c","time":1,"memory":64,
			"source":self.write("s.c",'#include <stdio.h>\nint main(int c,char**v){puts(v[1]);}'),
			"checker":self.builtin("lcmp"),
			"cases":{k:{"input":self.write(k+".in",""),"answer":self.write(k+".ans",k)} for k in ("A","B")}}
		self.assertEqual(self.execute(request)["verdict"],"AC")

	def test_communication(self):
		manager = r"""#include "csitest.hpp"
#include <cstdio>
int main(int argc, char** argv) {
	return csitest::interact(argc, argv, [](auto&, auto& reply, auto& send, auto&, auto& trace) {
		send << 6 << std::endl;
		FILE* second = fdopen(4, "w");
		fprintf(second, "8\n"); fflush(second);
		int a = reply.integer("first", 0, 100), b;
		FILE* other = fdopen(3, "r");
		if (fscanf(other, "%d", &b) != 1) return csitest::decision::fail("role 1");
		trace << a + b;
		return csitest::decision::ac();
	});
}"""
		request = {"mode":"batch","roles":2,"language":"c","time":2,"memory":128,
			"source":self.write("s.c",'#include <stdio.h>\nint main(int c,char**v){int x;scanf("%d",&x);printf("%d",x+v[1][0]-48);}'),
			"interactor":self.write("manager.cpp",manager),"checker":self.builtin("lcmp"),
			"cases":{"one":{"input":self.write("i",""),"answer":self.write("a","15")}}}
		report = self.execute(request)
		self.assertEqual(report["verdict"],"AC",report)
		self.assertEqual(len(report["cases"][0]["roles"]),2)

	def test_multiple_passes(self):
		request = {"mode":"batch","passes":2,"language":"c","time":1,"memory":128,
			"source":self.write("s.c",'#include <stdio.h>\nint main(int c,char**v){int x;scanf("%d",&x);printf("%d",x+v[1][0]-48);}'),
			"checker":self.write("multi.cpp",r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto&, auto& out, auto& answer) {
		int x = out.integer("value", 0, 100);
		if (x == 5) {
			std::ofstream("feedback/nextpass.in") << x;
			return csitest::decision::ac();
		}
		return x == answer.integer("answer", 0, 100) ? csitest::decision::ac() : csitest::decision::wa("end");
	});
}'''),
			"cases":{"1":{"input":self.write("i","4"),"answer":self.write("a","7")}}}
		report = self.execute(request)
		self.assertEqual(report["verdict"],"AC",report)
		self.assertEqual(len(report["cases"][0]["passes"]),2)

	def test_large_dataset(self):
		# Sparse files exercise 64-bit sizes and actual last-byte reads without reserving 20 GiB.
		data = {}
		for n,size in enumerate([8<<30,8<<30,4<<30]+[0]*197):
			f = self.work / f"case{n}"
			with f.open("wb") as out:
				if size:
					out.seek(size-1)
					out.write(b"Z")
			data[str(n)]={"input":str(f),"answer":self.write(f"answer{n}", "Z" if size else "E")}
		request = {"mode":"batch","language":"c","time":1,"memory":64,
			"source":self.write("main.c",'#include <stdio.h>\nint main(){int c=fseek(stdin,-1,SEEK_END)?EOF:getchar();putchar(c==EOF?69:c);}'),
			"checker":self.builtin("lcmp"),
			"cases":data}
		report = self.execute(request)
		self.assertEqual(report["verdict"],"AC")
		self.assertEqual(len(report["cases"]),200)

	def test_judge_errors_and_limits(self):
		empty=self.write("empty","")
		request={"mode":"batch","language":"c","time":0.1,"wall":0.6,"memory":64,
			"source":self.write("main.c","int main(){}"),
			"checker":self.write("fail.cpp",r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto&, auto&, auto&) { return csitest::decision::fail("bad data"); });
}'''),
			"policy":str(Path(__file__).parent.resolve()/"presets/oi.yaml"),
			"cases":{"a":{"input":empty,"answer":empty}}}
		report=self.execute(request,True)
		self.assertEqual(report["verdict"],"JE")
		self.assertNotIn("scoring",report)
		(self.work/"results").rename(self.work/"failed-checker")
		request["mode"]="selftest"; request["input"]=empty; request["outputKiB"]=4
		for name,code in [
			("TLE","int main(){for(;;){}}"),("RE","int main(){return 2;}"),("CE","invalid"),
			("OLE",'#include <stdio.h>\nint main(){for(int i=0;i<20000;i++)putchar(65);}'),
			("MLE",'#include <stdlib.h>\n#include <string.h>\nint main(){volatile char *x=malloc(256u<<20);for(int i=0;i<(256<<20);i+=4096)x[i]=1;}'),
		]:
			request["source"]=self.write("main.c",code)
			report=self.execute(request)
			self.assertEqual(report["verdict"],name,report)
			(self.work/"results").rename(self.work/name)

	def test_interactive_wait(self):
		request={"mode":"batch","time":0.3,"wall":0.6,"memory":64,"language":"c",
			"source":self.write("s.c",'#include <stdio.h>\nint main(){return getchar()==EOF;}'),
			"interactor":self.write("i.cpp",r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::interact(argc, argv, [](auto&, auto& reply, auto&, auto&, auto&) {
		reply.token("reply");
		return csitest::decision::ac();
	});
}'''),
			"checker":self.builtin("lcmp"),
			"cases":{"a":{"input":self.write("i",""),"answer":self.write("a","")}}}
		report=self.execute(request,True)
		self.assertEqual(report["verdict"],"JE",report)
		self.assertLess(report["cases"][0]["run"]["cpuSeconds"],0.3)

	def test_other_languages(self):
		programs = {
			"java": 'public class Main {public static void main(String[] a) {System.out.print("ok");}}',
			"kotlin": 'fun main() { print("ok") }',
			"python3": 'print("ok",end="")',
		}
		for lang, source in programs.items():
			with self.subTest(lang=lang):
				request = {"mode":"selftest","language":lang,"time":3,"memory":256,
					"source": self.write("source",source),"input":self.write("input","")}
				report = self.execute(request)
				run_dir = self.work/"results"
				try:
					self.assertEqual(report["verdict"],"OK", (
						report, (run_dir/"compile/stderr").read_text(), (run_dir/"compile/stdout").read_text(),
						(run_dir/"run/stderr").read_text() if (run_dir/"run/stderr").exists() else ""))
					self.assertEqual((run_dir/report["outputFile"]).read_text(),"ok")
				finally:
					run_dir.rename(self.work/lang)

	def test_independent_author_library(self):
		sources = ROOT / "example/a-plus-b"
		draft = {
			"default": "en", "en": {"title": "Sum", "body": "Print a+b."}, "time": 2, "memory": 128,
			"cases": {"1": {"source": "generated", "generator": "gen", "args": [], "seed": "-7"}},
			"programs": {
				"validator": {"role":"validator", "language":"cpp", "code":(sources/"validator.cpp").read_text()},
				"gen": {"role":"generator", "language":"cpp", "code":(sources/"generator.cpp").read_text()},
				"main": {"role":"main", "language":"c", "code":'#include <stdio.h>\nint main(){int a,b;scanf("%d%d",&a,&b);printf("%d",a+b);}'},
				"wrong": {"role":"WA", "language":"c", "code":'#include <stdio.h>\nint main(){puts("999");}'},
			},
		}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			def work(kind, payload, version=None):
				job = db.execute("INSERT INTO jobs(kind,rev,payload,version) VALUES(?,1,?,?)",
					(kind,json.dumps(payload),version)).lastrowid
				db.commit()
				subprocess.run([BINARY, "worker-once", self.work], check=True, timeout=180)
				result, verified = db.execute("SELECT result,verified FROM jobs WHERE id=?", (job,)).fetchone()
				return job, json.loads(result), json.loads(verified) if verified else None

			draft["cases"]["1"].update({"source":"manual","in":"1  2"})
			_, invalid, snapshot = work("verify",draft)
			self.assertIsNone(snapshot)
			row = invalid["rows"][-1]
			self.assertEqual((row["program"],row["point"],row["actual"]),("validator","1","输入非法"))
			self.assertIn("column 3 (b)",row["detail"])
			draft["cases"]["1"]["source"] = "generated"
			del draft["cases"]["1"]["in"]
			# Exercise the public csitest header in an uploaded generator inside isolate.
			draft["programs"]["digits"] = {"role":"generator","language":"cpp","code":r'''#include "csitest.hpp"
int main(int argc,char** argv) {
	return csitest::generate(argc,argv,[](auto& rng,auto args,auto& out) {
		csitest::options opts(args);
		if (opts.has("total")) {
			auto parts = rng.partition(2, opts.get<int>("total"), 1);
			const auto order = rng.permutation(2);
			out << parts[order[0]] << ' ' << parts[order[1]] << '\n';
		} else if (opts.get<bool>("mask", false)) {
			auto mask = rng.integer(0, UINT64_MAX);
			out << std::popcount(mask) << ' ' << std::popcount(~mask) << '\n';
		} else out << rng.next(opts.at<std::string>(0)) << '\n';
		opts.finish();
	});
}'''}
			draft["cases"]["2"] = {"source":"generated","generator":"digits","args":["[0-9]+"],"seed":"17"}
			_, invalid_pattern, rejected_snapshot = work("verify",draft)
			self.assertIsNone(rejected_snapshot)
			row = invalid_pattern["rows"][-1]
			self.assertEqual((row["program"],row["point"]),("digits","2"))
			self.assertIn("unbounded repetition",row["detail"])
			pair_rule = r"-?(0|[1-9][0-9]{0,2})\ -?(0|[1-9][0-9]{0,2})"
			draft["cases"]["2"]["args"] = [pair_rule]
			draft["programs"]["validator"]["code"] = (
				'#include "csitest.hpp"\nint main(){return csitest::validate([](auto& in){'
				'in.line("pair",csitest::pattern(' + json.dumps(pair_rule) + '));});}'
			)
			# Independently supplied answer checks the sum of the two generated parts.
			draft["cases"]["3"] = {"source":"generated","generator":"digits","args":["--total=4.7e1"],
				"seed":"-9223372036854775808","out":"47"}
			draft["cases"]["4"] = {"source":"generated","generator":"digits","args":["--mask"],
				"seed":"17","out":"64"}

			job, report, snapshot = work("verify",draft)
			self.assertTrue(report["passed"], report)
			self.assertNotIn("authorLibrary", snapshot)
			self.assertEqual(snapshot["showDetails"], "none")
			# Flow-style YAML must be parsed by the judge and stored in the snapshot,
			# so the site never has to re-parse the policy text.
			flow = json.loads(json.dumps(draft))
			flow["policy"] = "evaluation:\n    stop: first-failure\nfeedback: { showDetails: first-failure }\n"
			_, flow_report, flow_snapshot = work("verify",flow)
			self.assertTrue(flow_report["passed"], flow_report)
			self.assertEqual(flow_snapshot["showDetails"], "first-failure")
			problem = db.execute("INSERT INTO problems(rev,draft) VALUES(1,?)",(json.dumps(draft),)).lastrowid
			version = db.execute("INSERT INTO versions(problem,rev,data,report) VALUES(?,1,?,?)",
				(problem,json.dumps(snapshot),job)).lastrowid
			db.execute("UPDATE problems SET published=? WHERE id=?", (version,problem))
			for name, verdict in [("main","AC"),("wrong","WA")]:
				_, result, _ = work("submit",{"language":"c","source":draft["programs"][name]["code"]},version)
				self.assertEqual(result.get("verdict"),verdict,result)

	def test_numbered_generator_outputs(self):
		# File 2 uses the previous value in the same generator process. Public IDs need
		# not match file ordinals. Explicit answers catch swaps and stdout fallback.
		source = r'''#include "csitest.hpp"
#include <filesystem>
int main(int argc, char** argv) {
	return csitest::generate(argc,argv,[](auto&,auto args,auto& log) {
		int state = csitest::group()=="singleton" ? 30 : csitest::group().empty() ? 20 : 0;
		log << "999\n";
		csitest::write_test(1,[&](auto& file){file << ++state << '\n';});
		if (args.front() == "partial") return;
		if (args.front() == "folder") {std::filesystem::create_directory("2");return;}
		csitest::write_test(2,[&](auto& file){file << ++state << '\n';});
	});
}'''
		def point(batch, index, answer):
			return {"source":"generated","generator":"gen","args":["partial"],"seed":"7",
				"batch":batch,"outputIndex":index,"out":answer}
		draft = {"default":"en","en":{"title":"Echo","body":"Echo the integer."},"time":2,"memory":128,
			"policy":"evaluation: {stop: never, groups: {left: [3], right: [7], singleton: [9]}}",
			"cases":{"3":point("A",2,"22"),"7":point("A",1,"21"),"9":point("B",1,"31")},
			"programs":{"gen":{"role":"generator","language":"cpp","code":source},
			"validator":{"role":"validator","language":"c","code":'int main(){return 0;}'},
			"main":{"role":"main","language":"c","code":'#include <stdio.h>\nint main(){int x;scanf("%d",&x);printf("%d",x);}'},
			"wrong":{"role":"WA","language":"c","code":'int main(){return 0;}'}}}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			def work(kind, payload, version=None):
				job = db.execute("INSERT INTO jobs(kind,rev,payload,version) VALUES(?,1,?,?)",
					(kind,json.dumps(payload),version)).lastrowid
				db.commit()
				subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
				raw, snap = db.execute("SELECT result,verified FROM jobs WHERE id=?", (job,)).fetchone()
				attempt, = db.execute("SELECT directory FROM judge_materials WHERE job=?", (job,)).fetchone()
				return job,json.loads(raw),json.loads(snap) if snap else None,self.work/"artifacts"/attempt

			for mode in ["partial","folder"]:
				for c in draft["cases"].values(): c["args"] = [mode]
				_, failed, snap, _ = work("verify",draft)
				self.assertIsNone(snap)
				self.assertFalse(failed["passed"])
				row = failed["rows"][-1]
				self.assertEqual((row["program"],row["point"],row["actual"]),("gen","3","缺少生成文件"))
			for c in draft["cases"].values(): c["args"] = ["both"]
			_, trial, _, root = work("trial",{**draft,"trialPoint":"3"})
			self.assertTrue(trial["passed"],trial)
			self.assertEqual((root/"case-1/input").read_bytes(),b"22\n")
			job, result, snap, root = work("verify",draft)
			self.assertTrue(result["passed"],result)
			self.assertEqual([snap["cases"][i]["in"] for i in ["3","7","9"]],["22\n","21\n","31\n"])
			self.assertEqual(len(list(root.glob("case-*/generate/meta"))),2)
			pid = db.execute("INSERT INTO problems(rev,draft) VALUES(1,?)",(json.dumps(draft),)).lastrowid
			version = db.execute("INSERT INTO versions(problem,rev,data,report) VALUES(?,1,?,?)",
				(pid,json.dumps(snap),job)).lastrowid
			_, submission, _, root = work("submit",{"language":"c","source":draft["programs"]["main"]["code"]},version)
			self.assertEqual(submission["verdict"],"AC",submission)

	def test_testset_pinned_to_author_tools(self):
		main = '#include <stdio.h>\n#include <stdlib.h>\nint main(){if(getenv("CATSILICIDE_TESTSET") || getenv("CATSILICIDE_GROUP"))return 9;char s[64];scanf("%63s",s);puts(s);}'
		generator = '#include "csitest.hpp"\nint main(){std::cout << csitest::testset() << ":" << csitest::group() << std::endl;}'
		validator = r'''#include "csitest.hpp"
int main() {
	return csitest::validate([](auto& in) {
		in.require(in.token("context") == std::string(csitest::testset()) + ":" + std::string(csitest::group()), "unexpected dataset");
		in.newline();
	});
}'''
		checker = r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto& input, auto& output, auto& answer) {
		if (input.token("context") != std::string(csitest::testset()) + ":" + std::string(csitest::group()))
			return csitest::decision::fail("wrong checker context");
		return output.token("reply") == answer.token("answer") ? csitest::decision::ac() : csitest::decision::wa("echo");
	});
}'''
		draft = {"default":"en","en":{"title":"Echo","body":"Echo the label."},"time":2,"memory":128,
			"cases":{"1":{"source":"generated","generator":"gen","args":[],"seed":"42"}},
			"checker":{"kind":"custom","code":checker},
			"programs":{"gen":{"role":"generator","language":"cpp","code":generator},
			"validator":{"role":"validator","language":"cpp","code":validator},
			"main":{"role":"main","language":"c","code":main},
			"wrong":{"role":"WA","language":"c","code":'#include <stdio.h>\nint main(){puts("wrong");}'}}}
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			pid = db.execute("INSERT INTO problems(rev,draft) VALUES(1,?)",(json.dumps(draft),)).lastrowid
			def work(kind,payload,version=None):
				job = db.execute("INSERT INTO jobs(kind,problem,rev,payload,version) VALUES(?,?,1,?,?)",
					(kind,pid,json.dumps(payload),version)).lastrowid
				db.commit()
				subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
				result,snapshot = db.execute("SELECT result,verified FROM jobs WHERE id=?",(job,)).fetchone()
				return job,json.loads(result),json.loads(snapshot) if snapshot else None
			for invalid,detail in [
				('testset: ""',"evaluation.testset"),
				("groups: {small: [1], large: [1]}","case assigned more than once: 1"),
				("groups: {small: [2]}","unknown case in group small: 2"),
			]:
				with self.subTest(invalid=invalid):
					draft["policy"] = "evaluation: {stop: never, " + invalid + "}"
					_,bad,snapshot = work("verify",draft)
					self.assertIsNone(snapshot)
					self.assertEqual(bad["rows"][-1]["program"],"YAML")
					self.assertIn(detail,bad["rows"][-1]["actual"])
			policies = [
				("campus","small","evaluation: {stop: first-failure, testset: campus, groups: {small: [1]}}"),
				("finals","large","evaluation: {stop: never, testset: finals}\nscoring: {groups: [{id: large, points: 100, method: min, cases: '*'}]}"),
			]
			for rev,(name,group,policy) in enumerate(policies,1):
				draft["policy"] = policy
				draft["toolTests"] = {"valid":{"tool":"validator","input":name+":\n","expected":"VALID"},
					"checker":{"tool":"checker","input":name+":\n","output":"ok","answer":"ok","expected":"AC"}}
				job,result,snapshot = work("verify",draft)
				self.assertTrue(result.get("passed"),result)
				self.assertEqual(snapshot["cases"]["1"]["in"], name+":"+group+"\n")
				version = db.execute("INSERT INTO versions(problem,rev,data,report) VALUES(?,?,?,?)",
					(pid,rev,json.dumps(snapshot),job)).lastrowid
				db.execute("UPDATE problems SET published=?,rev=?,draft=? WHERE id=?",(version,rev,json.dumps(draft),pid))
				if rev==1: old_version=version
			_,pinned,_ = work("submit",{"language":"c","source":main},old_version)
			self.assertEqual(pinned.get("verdict"),"AC",pinned)

	def test_published_versions_use_current_builtin(self):
		# Upstream icmp reads the first official integer. The new single-value rule checks the answer tail.
		legacy = {"time": 2, "memory": 128, "authorToolchain":"waaa-author-1", "checker":{"kind":"icmp"},
			"programs":{}, "cases":{"1":{"source":"manual","in":"","out":"7 note"}}}
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			pid = db.execute("INSERT INTO problems(rev,draft) VALUES(1,'{}')").lastrowid
			versions = []
			for revision, snapshot in enumerate([legacy, {**legacy, "authorLibrary":"catsilicide-1"}], 1):
				report = db.execute("INSERT INTO jobs(kind,problem,rev,payload,state) VALUES('verify',?,?, '{}','done')",
					(pid,revision)).lastrowid
				versions.append(db.execute("INSERT INTO versions(problem,rev,data,report) VALUES(?,?,?,?)",
					(pid,revision,json.dumps(snapshot),report)).lastrowid)
			db.execute("UPDATE problems SET published=? WHERE id=?", (versions[-1],pid))
			for version in versions:
				payload = json.dumps({"language":"c","source":'#include <stdio.h>\nint main(){puts("7");}'})
				job = db.execute("INSERT INTO jobs(kind,problem,rev,payload,version) VALUES('submit',?,1,?,?)",
					(pid,payload,version)).lastrowid
				db.commit()
				subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
				result = json.loads(db.execute("SELECT result FROM jobs WHERE id=?",(job,)).fetchone()[0])
				self.assertEqual(result.get("verdict"), "JE", result)
				self.assertEqual(result["cases"][0]["checker"]["execution"]["exitCode"], 3, result)

	def test_independent_interaction_and_scoring(self):
		tool = (ROOT/"example/a-plus-b").resolve()
		request = {"mode":"batch", "language":"c", "time":2, "memory":128,
			"source":self.write("s.c",'#include <stdio.h>\nint main(){int a,b;scanf("%d%d",&a,&b);printf("%d\\n",a+b);fflush(stdout);}'),
			"interactor":str(tool/"interactor.cpp"), "checker":str(tool/"checker.cpp"),
			"cases":{"1":{"input":self.write("in","3 4"),"answer":self.write("ans","7")}}}
		request["interactor"] = self.write("named-interactor.cpp", r'''#include "csitest.hpp"
int main(int n,char** argv){
	return csitest::interact(n,argv,[](auto& input,auto& reply,auto& send,auto&,auto& trace){
		if (csitest::testset()!="dialogue" || csitest::group()!="interactive") return csitest::decision::fail("wrong dataset");
		send << input.line("pair") << std::endl;
		trace << reply.integer("sum",0,100);
		return csitest::decision::ac();
	});
}''')
		request["policy"] = self.write("dialogue.yaml","evaluation: {stop: never, testset: dialogue}\nscoring: {groups: [{id: interactive, method: all, points: 100, cases: [1]}]}")
		self.assertEqual(self.execute(request)["verdict"],"AC")
		(self.work/"results").rename(self.work/"first-run")
		request.pop("interactor")
		request["source"] = self.write("partial.c",'#include <stdio.h>\nint main(){puts("25");}')
		request["checker"] = self.write("points.cpp", '#include "csitest.hpp"\nint main(int n,char** a){return csitest::check(n,a,[](auto&,auto& out,auto&){return csitest::decision::points(out.integer("score",0,100)/100.0);});}')
		request["policy"] = str(ROOT/"judge/presets/oi.yaml")
		self.assertEqual(self.execute(request)["scoring"]["score"],25)

	def test_multilingual_author_programs(self):
		draft = {
			"default": "en", "en": {"title": "Echo", "body": "Echo one integer."},
			"time": 3, "memory": 256,
			"cases": {"seed": {"source": "generated", "generator": "gen", "args": [], "seed": "42"}},
			"programs": {
				"gen": {"role": "generator", "language": "python3", "code": "import sys\nassert sys.version_info[:3] == (3,9,18) and sys.pypy_version_info[:3] == (7,3,15)\nprint(sys.argv[1])"},
				"validator": {"role": "validator", "language": "c", "code": '#include <stdio.h>\n#if __GNUC__ != 13 || __GNUC_MINOR__ != 2 || __GNUC_PATCHLEVEL__ != 0 || defined(__STRICT_ANSI__) || __STDC_VERSION__ != 201112L\n#error Wrong C toolchain\n#endif\nint main(void){int n;return scanf("%d",&n)!=1||n!=42;}'},
				"main": {"role": "main", "language": "java", "code": "public class Main {public static void main(String[] a){if(!Runtime.version().toString().startsWith(\"21.0.4+\"))throw new Error();System.out.println(new java.util.Scanner(System.in).nextInt());}}"},
				"other": {"role": "AC", "language": "kotlin", "code": "fun main(){check(KotlinVersion.CURRENT == KotlinVersion(1,9,24));println(readLine()!!)}"},
				"wrong": {"role": "WA", "language": "cpp", "code": '#include <iostream>\n#if __GNUC__ != 13 || __GNUC_MINOR__ != 2 || __GNUC_PATCHLEVEL__ != 0 || defined(__STRICT_ANSI__) || __cplusplus != 202002L\n#error Wrong C++ toolchain\n#endif\nint main(){std::cout<<0;}'},
			},
		}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			db.execute("INSERT INTO jobs(kind,rev,payload) VALUES ('verify',1,?)", (json.dumps(draft),))
			db.commit()
			subprocess.run([BINARY, "worker-once", self.work], check=True, timeout=150)
			report = json.loads(db.execute("SELECT result FROM jobs").fetchone()[0])
			self.assertTrue(report.get("passed"), report)
			verified = json.loads(db.execute("SELECT verified FROM jobs").fetchone()[0])
			self.assertEqual(verified["authorToolchain"], "waaa-author-1")

	def test_verify_reports_missing_materials_before_compiling(self):
		draft = {
			"default": "en", "en": {}, "zh": {"title": "标题", "body": "正文"},
			"samples": [{"input": "2", "output": "4"}], "cases": {}, "programs": {},
			"time": 1, "memory": 128,
		}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())

			def verify():
				job = db.execute("INSERT INTO jobs(kind,rev,payload) VALUES('verify',1,?)", (json.dumps(draft),)).lastrowid
				db.commit()
				subprocess.run([BINARY, "worker-once", self.work], check=True, timeout=90)
				return json.loads(db.execute("SELECT result FROM jobs WHERE id=?", (job,)).fetchone()[0])

			first = verify()
			self.assertFalse(first["passed"])
			self.assertCountEqual([r["expected"] for r in first["rows"]], [
				"标题", "题目描述", "至少一个评测测试点", "输入校验器", "主标程", "至少一份预期失败或部分分的参考解",
			])
			self.assertTrue(all("English" in r["detail"] for r in first["rows"] if r["program"] == "题面"))
			draft["en"]["title"] = "Square"
			draft["submissionType"] = "answers"
			draft["cases"]["1"] = {"source": "manual", "in": "2", "out": "4"}
			self.assertCountEqual([r["expected"] for r in verify()["rows"]], ["题目描述", "输入校验器"])
			del draft["submissionType"]
			draft["en"]["body"] = "Square the integer."
			draft["programs"] = {
				"main": {"role": "main", "language": "cpp", "code": "#include <bits/stdc++.h>\nint main(){int n;std::cin>>n;std::cout<<n*n;}"},
				"wrong": {"role": "WA", "language": "c", "code": "int main(){}"},
				"validator": {"role": "validator", "language": "c", "code": "int main(){}"},
			}
			result = verify()
			self.assertTrue(result["passed"], result)
			draft["programs"]["main"]["code"] = "#include <missing_test_header.hpp>\nint main(){}"
			failed = verify()
			self.assertFalse(failed["passed"])
			row, = failed["rows"]
			self.assertEqual((row["program"], row["point"]), ("main", "编译"))
			self.assertIn("missing_test_header.hpp", row["detail"])

	def test_trial_runs_all_solutions_on_one_point(self):
		draft = {
			"default": "en", "en": {}, "time": 1, "memory": 64,
			"cases": {"1": {"source": "manual", "in": "1"}, "2": {"source": "manual", "in": "1 1"}},
			"trialPoint": "2", "trialSolution": "main",
			"programs": {
				"main": {"role": "main", "language": "c", "code": '#include <stdio.h>\nint main(){puts("2");}'},
				"validator": {"role": "validator", "language": "cpp",
					"code": (ROOT / "example/a-plus-b/validator.cpp").read_text()},
				"wrong": {"role": "WA", "language": "c", "code": '#include <stdio.h>\nint main(){puts("0");}'},
			},
		}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			db.execute("INSERT INTO jobs(kind,rev,payload) VALUES('trial',1,?)", (json.dumps(draft),))
			db.commit()
			subprocess.run([BINARY, "worker-once", self.work], check=True, timeout=90)
			report = json.loads(db.execute("SELECT result FROM jobs").fetchone()[0])
			self.assertCountEqual([(r["point"], r["program"], r["actual"]) for r in report["rows"]],
				[("2", "main", "AC"), ("2", "wrong", "WA")])

	def test_multicase_markup_and_malformed_index(self):
		data = "2\r\n3\r\na b\r\n1\r\nx"
		validator = """#include "csitest.hpp"
int main() {
	return csitest::validate([](auto& in) {
		int t = in.integer("t", 1, 2);
		in.newline();
		while (t--) in.test_case([](auto& row) {
			auto length = row.integer("length", 1, 3);
			row.newline();
			auto line = row.line("text");
			row.require(line.size() == length, "wrong length");
			row.feature("spaces", line.find(' ') != line.npos);
		});
	});
}"""
		draft = {"default":"en", "en":{}, "trialPoint":"9", "time":2, "memory":128,
			"cases":{"9":{"source":"manual","in":data}},
			"programs":{"validator":{"role":"validator","language":"cpp","code":validator},
			"main":{"role":"main","language":"c","code":"int main(){}"}}}
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			def trial(passed=True):
				job = db.execute("INSERT INTO jobs(kind,rev,payload) VALUES('trial',1,?)",(json.dumps(draft),)).lastrowid
				db.commit()
				subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
				report = json.loads(db.execute("SELECT result FROM jobs WHERE id=?", (job,)).fetchone()[0])
				self.assertEqual(report.get("passed"),passed,report)
				return report
			rejected = trial(False)
			self.assertEqual(rejected["rows"][-1]["actual"], "输入非法")
			self.assertIn("line 1, column 2: expected LF", rejected["rows"][-1]["detail"])
			draft["programs"]["validator"]["code"] = validator.replace("int t =", "in.allow_crlf(); int t =")
			report = trial()
			self.assertEqual(report["insights"]["markup"], [{"point":"9","slot":1,"groups":2}])
			root = self.work / "artifacts" / report["markupAttempt"] / "case-1"
			raw = (root / "input").read_bytes()
			import struct
			spans = struct.iter_unpack("<QQ", (root / "markup.idx").read_bytes())
			self.assertEqual([raw[a:b] for a,b in spans], [b"3\r\na b\r\n", b"1\r\nx"])
			self.assertEqual(report["insights"]["features"], [{"name":"spaces","hit":"9"}])
			draft["programs"]["validator"]["code"] = r'''#include <fstream>
int main(){std::ofstream("catsilicide-observations") << "catsilicide-observations-1\nM\t0\t999999\ncomplete\n";}'''
			bad = trial()["insights"]
			self.assertTrue(bad["partial"])
			self.assertEqual(bad["markup"], [])

	def test_expected_wa_requires_a_wrong_answer(self):
		draft = {
			"default": "en", "en": {"title": "Echo", "body": "Echo."}, "time": 1, "memory": 64,
			"cases": {"1": {"source": "upload", "in": "1", "out": "1"}},
			"programs": {
				"main": {"role": "main", "language": "c", "code": '#include <stdio.h>\nint main(){puts("1");}'},
				"validator": {"role": "validator", "language": "c", "code": "int main(){}"},
			},
			"checker": {"kind": "custom", "code": r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto&, auto& out, auto&) {
		if (out.integer("value", 0, 2) == 2) return csitest::decision::fail("checker failure");
		return csitest::decision::ac();
	});
}'''},
		}
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			for point, expected, source in [
				("编译", "RE", "invalid"), ("1", "RE", "int main(){return 1;}"), ("1", "TLE", "int main(){for(;;){}}"),
				("1", "JE", '#include <stdio.h>\nint main(){puts("2");}'),
				("1", "OLE", '#include <stdio.h>\nint main(){for(;;)putchar(65);}'),
			]:
				with self.subTest(point=point, expected=expected):
					draft["programs"]["wrong"] = {"role":"WA", "language":"c", "code":source}
					job = db.execute("INSERT INTO jobs(kind,rev,payload) VALUES('verify',1,?)",(json.dumps(draft),)).lastrowid
					db.commit()
					subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
					result,snapshot = db.execute("SELECT result,verified FROM jobs WHERE id=?",(job,)).fetchone()
					report = json.loads(result)
					self.assertFalse(report["passed"],report)
					self.assertIsNone(snapshot)
					actual = [(r["program"], r["point"], r["actual"]) for r in report["rows"]]
					self.assertIn(("wrong", point, expected), actual, report)

	def test_expected_partial_uses_whole_problem_score(self):
		policy = """evaluation: {stop: never}
scoring:
    rawMaximum: 5
    groups:
        - {id: small, points: 30, method: all, cases: [1]}
        - {id: full, points: 70, method: min, cases: [2], requires: [small]}"""
		echo = '#include <stdio.h>\nint main(){int n; scanf("%d",&n); printf("%d",n);}'
		checker = r'''#include "csitest.hpp"
int main(int argc,char** argv) {
	return csitest::check(argc,argv,[](auto&,auto& out,auto& ans) {
		auto value=out.integer("value",0,99);
		if(value==99) return csitest::decision::fail("checker failed");
		return csitest::decision::points(value==ans.integer("answer",1,2) ? 5 : 0);
	});
}'''
		draft = {"default":"en","en":{"title":"Echo","body":"Echo the input."},"time":1,"memory":128,
			"cases":{str(n):{"source":"manual","in":str(n),"out":str(n)} for n in (1,2)},
			"policy":policy,"programs":{"main":{"role":"main","language":"c","code":echo},
				"validator":{"role":"validator","language":"c","code":"int main(){}"}}}
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			pid = db.execute("INSERT INTO problems(rev,draft) VALUES(1,'{}')").lastrowid
			def work(kind,payload,version=None):
				job = db.execute("INSERT INTO jobs(kind,problem,rev,payload,version) VALUES(?,?,1,?,?)",
					(kind,pid,json.dumps(payload),version)).lastrowid
				db.commit()
				subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=90)
				result,snap = db.execute("SELECT result,verified FROM jobs WHERE id=?",(job,)).fetchone()
				return job,json.loads(result),snap
			one = '#include <stdio.h>\nint main(){puts("1");}'
			two = '#include <stdio.h>\nint main(){puts("2");}'
			bad = '#include <stdio.h>\nint main(){int n; scanf("%d",&n); printf("%d",n==1?99:n);}'
			for numeric,source,actual,score in [
				(False,one,"POINTS",30), (True,echo,"AC",100),
				(True,two,"零分",0), (True,bad,"JE",None),
			]:
				with self.subTest(actual=actual):
					if numeric: draft["checker"] = {"kind":"custom","code":checker}
					draft["programs"]["partial"] = {"role":"POINTS","language":"c","code":source}
					job,report,snap = work("verify",draft)
					row = next(r for r in report["rows"] if r["program"]=="partial" and r["point"]=="整题")
					self.assertEqual(row["actual"],actual,report)
					self.assertEqual(report["passed"],actual=="POINTS",report)
					if score is not None:
						earned,maximum = row["detail"].removeprefix("整题得分 ").split(" / ")
						self.assertEqual((float(earned),float(maximum)),(score,100))
					if actual=="POINTS":
						version = db.execute("INSERT INTO versions(problem,rev,data,report) VALUES(?,1,?,?)",
							(pid,snap,job)).lastrowid
						_,submission,_ = work("submit",{"language":"c","source":source},version)
						self.assertEqual(submission["scoring"]["score"],30,submission)
					else: self.assertIsNone(snap)

	def test_pending_studio_point_lifetime(self):
		ref = "1/pending"
		point = self.work / "points" / ref
		point.parent.mkdir(parents=True)
		point.write_text("pending input")
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			draft = json.dumps({"cases": {"1": {"inFile": ref}}})
			db.execute("INSERT INTO studio_stages VALUES('stage',1,1,1,?,unixepoch()+86400)", (draft,))
			db.execute("INSERT INTO point_files(ref) VALUES(?)", (ref,))
			db.commit()
			command = [BINARY, "worker-once", self.work]
			subprocess.run(command, check=True)
			self.assertTrue(point.is_file())
			db.execute("UPDATE studio_stages SET expires=0")
			db.commit()
			subprocess.run(command, check=True)
			self.assertFalse(point.exists())

	def test_output_file_replay_and_expiry(self):
		ref = "1/" + "b" * 32
		path = self.work / "points" / ref
		path.parent.mkdir(parents=True)
		path.write_bytes(b"42\n")
		manifest = {"submissionType":"answers","authorToolchain":"waaa-author-1","programs":{},
			"cases":{"one":{"source":"upload","in":"public","out":"42\n"}}}
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			report = db.execute("INSERT INTO jobs(kind,problem,rev,payload,state,verified) VALUES('verify',1,1,?,'done',?)",(json.dumps(manifest),json.dumps(manifest))).lastrowid
			db.execute("INSERT INTO versions(id,problem,rev,data,report) VALUES(1,1,1,?,?)",(json.dumps(manifest),report))
			db.execute("INSERT INTO point_files(ref) VALUES(?)",(ref,))
			db.execute("INSERT INTO jobs(kind,problem,rev,version,payload) VALUES('submit',1,1,1,?)",
				(json.dumps({"answers":{"one":{"outFile":ref}}}),))
			db.commit()
			command = [BINARY,"worker-once",self.work]
			env = dict(os.environ, OJ_RETENTION_DAYS="0")
			subprocess.run(command,env=env,check=True)
			result = json.loads(db.execute("SELECT result FROM jobs WHERE kind='submit'").fetchone()[0])
			self.assertEqual(result["verdict"], "AC", result)
			self.assertNotIn("compile",result)
			saved = next((self.work/"artifacts").glob("judgement-*"))
			replay = subprocess.run([BINARY,saved/"request.json",self.work/"replay"],capture_output=True,check=True)
			self.assertEqual(json.loads(replay.stdout)["verdict"],"AC")
			subprocess.run(command,env=env,check=True)
			self.assertFalse(path.exists())
			self.assertEqual(db.execute("SELECT payload FROM jobs WHERE kind='submit'").fetchone()[0], "null")

	def test_worker(self):
		db = sqlite3.connect(self.work/"oj.sqlite")
		db.executescript((ROOT/"server/schema.sql").read_text())
		payload = json.dumps({"language":"c","source":'int main(){return 0;}','input':''})
		db.execute("INSERT INTO jobs(kind,rev,payload) VALUES ('selftest',1,?)",(payload,))
		db.commit()
		subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=60)
		job = db.execute("SELECT state,result FROM jobs").fetchone()
		self.assertEqual(job[0],"done")
		self.assertEqual(json.loads(job[1])["verdict"],"OK")
		self.assertEqual(db.execute("SELECT count(*) FROM judgements WHERE current=1 AND result=?", (job[1],)).fetchone()[0],1)
		saved = next((self.work/"artifacts").glob("judgement-*"))
		saved = saved.rename(self.work/"moved")
		replay = subprocess.run([BINARY,saved/"request.json",self.work/"replay"],check=True,capture_output=True)
		self.assertEqual(json.loads(replay.stdout)["verdict"],"OK")
		db.close()

	def test_inline_selftest_worker(self):
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			payload = {"language": "c", "source": "#include <stdio.h>\nint main(){int x;scanf(\"%d\",&x);printf(\"%d\",x*x);}", "input": "7"}
			db.execute("INSERT INTO selftests(token,limits,payload,expires) VALUES('test','{}',?,unixepoch()+300)", (json.dumps(payload),))
			db.commit()
			subprocess.run([BINARY, "worker-once", self.work], check=True, timeout=60)
			result, payload = db.execute("SELECT result,payload FROM selftests").fetchone()
			result = json.loads(result)
			self.assertEqual((result["verdict"], result["output"]), ("OK", "49"))
			self.assertEqual(json.loads(payload), {})
			self.assertEqual(db.execute("SELECT count(*) FROM judgements").fetchone()[0], 0)
			self.assertFalse(list((self.work / "artifacts").iterdir()))

	def test_contest_version_survives_cleanup(self):
		with sqlite3.connect(self.work/"oj.sqlite") as db:
			db.executescript((ROOT/"server/schema.sql").read_text())
			db.execute("INSERT INTO problems(id,rev,draft) VALUES(1,1,'{}')")
			for rev in [1,2]:
				report = db.execute("INSERT INTO jobs(kind,problem,rev,payload,state,verified) VALUES('verify',1,?,'{}','done','{}')",(rev,)).lastrowid
				db.execute("INSERT INTO versions(id,problem,rev,data,report) VALUES(?,1,?,'{}',?)",(rev,rev,report))
			db.execute("INSERT INTO contests(id,name,starts_at) VALUES(1,'test',0)")
			db.execute("INSERT INTO contest_problems(contest,problem,version,position) VALUES(1,1,1,0)")
			db.commit()
			subprocess.run([BINARY,"worker-once",self.work],check=True,timeout=60)
			self.assertEqual(db.execute("SELECT id FROM versions").fetchall(), [(1,)])

	def test_worker_refuses_unknown_database_before_recovery(self):
		with sqlite3.connect(self.work / "oj.sqlite") as db:
			db.executescript((ROOT / "server/schema.sql").read_text())
			db.execute("INSERT INTO jobs(kind,rev,payload,state) VALUES('selftest',1,'{}','running')")
			for version in (0, 2):
				with self.subTest(version=version):
					db.execute(f"PRAGMA user_version={version}")
					db.commit()
					attempt = subprocess.run([BINARY, "worker-once", self.work],
						capture_output=True, text=True, timeout=10)
					self.assertNotEqual(attempt.returncode, 0)
					diagnostic = json.loads(attempt.stdout)
					self.assertEqual(diagnostic["verdict"], "JE")
					self.assertEqual(db.execute("PRAGMA user_version").fetchone(), (version,))
					self.assertEqual(db.execute("SELECT state,result FROM jobs").fetchall(), [("running", None)])
					self.assertEqual(db.execute("SELECT current,state FROM judgements").fetchall(), [(1, "running")])

	def test_interruption_and_expiry(self):
		db = sqlite3.connect(self.work/"oj.sqlite")
		db.executescript((ROOT/"server/schema.sql").read_text())
		payload = json.dumps({"language":"c","source":"int main(){}","input":"private"})
		db.execute("INSERT INTO jobs(kind,rev,payload,state) VALUES('selftest',1,?,'running')",(payload,))
		created = db.execute("SELECT created FROM jobs").fetchone()[0]
		db.commit()
		command = [BINARY,"worker-once",self.work]
		env = dict(os.environ,OJ_RETENTION_DAYS="0")
		subprocess.run(command,check=True,env=env)
		rows = db.execute("SELECT current,json_extract(result,'$.verdict') FROM judgements ORDER BY id").fetchall()
		self.assertEqual(rows,[(0,"JE"),(1,"OK")])
		subprocess.run(command,check=True,env=env)
		self.assertEqual(db.execute("SELECT payload,created FROM jobs").fetchone(),("null",created))
		self.assertFalse(list((self.work/"artifacts").iterdir()))
		self.assertNotIn("output",json.loads(db.execute("SELECT result FROM jobs").fetchone()[0]))
		db.close()

	def test_malformed_checker_score(self):
		request = {
			"mode": "answers", "time": 1, "memory": 128,
			"checker": self.write("chk.cpp", '#include <fstream>\nint main(int, char** argv) { std::ofstream(argv[4]) << "0.5oops"; return 7; }'),
			"policy": str(Path(__file__).parent.resolve() / "presets/oi.yaml"),
			"cases": {"1": {"input": self.write("input", ""), "answer": self.write("answer", ""),
				"output": self.write("output", "")}},
		}
		report = self.execute(request, expected_je=True)
		self.assertEqual(report["cases"][0]["checker"]["verdict"], "JE", report)

	def test_numeric_checker_and_groups(self):
		request = {
			"mode": "batch", "language": "c", "time": 1, "memory": 128,
			"source": self.write("prog.c", "int main() {}"),
			"checker": self.write("chk.cpp", r'''#include "csitest.hpp"
int main(int argc, char** argv) {
	return csitest::check(argc, argv, [](auto& in, auto&, auto&) {
		return csitest::decision::points(in.integer("tenths", 0, 10) / 10.0);
	});
}'''),

			"policy": str(Path(__file__).parent.resolve() / "presets/oi.yaml"),
			"cases": {k: {"input": self.write(k+".in", n), "answer": self.write(k+".ans", "")}
				for k,n in [("a","5"),("b","10")]},
		}
		report = self.execute(request)
		self.assertEqual(report["scoring"]["score"], 75)
		self.assertEqual(report["cases"][0]["checker"]["points"], 0.5)
		(self.work / "results").rename(self.work / "mean-only")
		request["policy"] = self.write("groups.yaml", """evaluation: {stop: never}
scoring:
    groups:
        - {id: gate, points: 20, method: all, cases: [a, b]}
        - {id: extra, points: 25, method: all, cases: [c], requires: [gate]}
        - {id: advanced, points: 5, method: min, cases: [d], requires: [extra]}
        - {id: floor, points: 40, method: min, cases: [e, f]}
        - {id: average, points: 10, method: mean, cases: [g, h]}
""")
		for key, value in {"c":"10", "d":"10", "e":"10", "f":"5", "g":"0", "h":"10"}.items():
			request["cases"][key] = {"input":self.write(key+".in",value),"answer":self.write(key+".ans","")}
		for value, gate_scores, total in [("5", [0,0,0], 25), ("10", [20,25,5], 75)]:
			self.write("a.in",value)
			score = self.execute(request)["scoring"]
			self.assertEqual([group["score"] for group in score["groups"]],gate_scores+[20,5])
			self.assertEqual([group["eligible"] for group in score["groups"]],[True,value=="10",value=="10",True,True])
			self.assertEqual((score["score"],score["maximum"]),(total,100))
			(self.work / "results").rename(self.work / ("gate-"+value))


if __name__ == "__main__":
	unittest.main()
