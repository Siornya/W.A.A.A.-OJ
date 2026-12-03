# CatSilicide 评测手册

普通代码题经过编译、运行和答案检查。validator 检查输入，主标程补齐或核对标准输出，checker 按正式配置给出单点判定。在工作台中设置的预期 AC、WA 等是验题的对照结果。缺少边界数据时，错解可能全点 AC；此时应补点再验题。发布使用验题通过时固定的输入和答案。

## 编译环境与语言选择

| 语言   | 单文件出题程序 | 固定环境                    | 选手额外选择                         |
| ------ | -------------- | --------------------------- | ------------------------------------ |
| C      | `.c`           | GCC 13.2.0，GNU C11         | —                                    |
| C++    | `.cpp`         | G++ 13.2.0，GNU C++20       | 同一编译器的 GNU C++14、C++17、C++23 |
| Java   | `.java`        | OpenJDK 21.0.4              | OpenJDK 17.0.17                      |
| Kotlin | `.kt`          | Kotlin/JVM 1.9.24           | —                                    |
| Python | `.py`          | PyPy3 7.3.15，Python 3.9.18 | —                                    |

出题人按语言族选择选手可用语言。选手在提交页选择允许的具体版本。多文件模式将入口源文件与辅助源码作为同一份程序提交，保留文件名；相关限制和语言标识分别见[文件接收](../server/data.ts)及[语言定义](../shared/problem.ts)。

## 判定与反馈

普通 ICPC 题可直接载入以下模板。若比赛允许展示正式提交的运行指标，把该题的 `showPerformance` 改为 `true`，重新验题后将这个正式版本用于比赛。

```yaml
evaluation:
    stop: first-failure
feedback:
    showDetails: all
    showPerformance: false
```

`feedback.showDetails` 控制提交结果里暴露多少测试点信息，默认 `all`：

- `none`：只给整题判定（如 `WA`），不暴露失败点，也不显示评测中的占位方块。
- `first-failure`：额外给出首次失败的测试点编号（`WA #3`），不显示完整方块。
- `all`：显示全部测试点的判定方块；评测中先按测试点数量显示转圈方块，完成后自动刷新。

方块直接写出该点判定与运行指标（指标仍受 `showPerformance` 控制），计分题按 `scoring.groups` 的子任务分组显示。比赛进行中的提交一律按 `none` 处理，赛后恢复。旧的 `showFailedCase` 和 `showCases` 仍可解析（分别对应 `first-failure` 和 `all`/`none`），但新题建议只写 `showDetails`。

可选的 `evaluation.testset` 给这一版数据命名，例如 `testset: finals`。名称为 1–128 字节且不能包含控制字符。生成器、输入校验器、checker 和交互器可通过 `csitest::testset()` 读取；未指定时该接口返回 `tests`。其他语言可读取环境变量 `CATSILICIDE_TESTSET`。单点测试和工具专项测试使用当前草稿的配置。正式评测使用提交绑定的版本，选手程序没有这个环境变量。

### 按子任务校验输入

计分题直接复用 `scoring.groups` 中的测试点归属。每个组的 `id` 就是 validator 读到的组名，也是 `requires` 引用的标识。

```yaml
evaluation:
    stop: never
scoring:
    groups:
        - { id: small, points: 30, method: min, cases: [1, 2] }
        - { id: full, points: 70, method: min, cases: [3], requires: [small] }
```

普通 ICPC 题可以在 `evaluation.groups` 中按测试点编号分组。未列出的点使用空组名。例如，下面的配置只让 1、2 号点接受小数据约束。

```yaml
evaluation:
    stop: first-failure
    groups:
        small: [1, 2]
```

```cpp
#include "csitest.hpp"

int main() {
	return csitest::validate([](csitest::input& in) {
		in.integer("n", 1, csitest::group() == "small" ? 1000 : 200000);
		in.newline();
	});
}
```

组名作用于整个测试文件。可用 `cases: "*"` 或 `small: "*"` 指定全部测试点。一个测试点最多属于一组，未知点号或重复归属会使验题失败。计分题的每个点都要归组。

单点测试和整题验题都会向有组名的 validator 传入两个参数 `--group` 和组名。C++ 程序可用 `csitest::group()` 读取组名。其他语言也可读取环境变量 `CATSILICIDE_GROUP`。生成器、checker 和交互器同样可以读取当前组名。一次生成多个文件时，生成器取得所有目标点共有的组名，跨组时取得空串。validator 独立用例可选择 YAML 中的组，默认无分组。用例随草稿保存，整题验题时运行。删除或更名后的组会产生配置错误，需要更新用例。正式评测读取提交绑定版本的 YAML，选手程序无法读取该环境变量。

题库练习始终展示实际运行过的选手代码的性能摘要。编译失败或只检查答案文件时没有选手运行数据。比赛读取开赛用题锁定版本的策略。OI 和 IOI 模板控制按点或分组计分，校赛榜使用 ICPC 规则。判定速查、自测、交互通信与多轮协议详见[站内评测说明](../src/help/judging.html)；可直接载入的原文在[模板目录](../judge/presets)。

## 独立运行一次评测

Linux 主机准备好 isolate、cgroup v2 和 OJ 固定工具链后，可从仓库根目录执行以下示例。输入文件路径相对于清单所在目录解析，最后一个参数指向尚未创建的结果目录。

```sh
work=$(mktemp -d)
cp example/main.cpp "$work/main.cpp"
printf '7\n' > "$work/input"
printf '%s\n' '{"mode":"selftest","language":"cpp","time":2,"memory":128,"source":"main.cpp","input":"input"}' > "$work/request.json"
judge/build/catsilicide "$work/request.json" "$work/result" > "$work/report.json"
node --input-type=module - "$work" <<'JS'
import { readFileSync } from "node:fs";
import { join } from "node:path";
const dir = process.argv[2];
const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
if (report.verdict !== "OK") throw Error(JSON.stringify(report));
console.log(readFileSync(join(dir, "result", report.outputFile), "utf8").trim());
JS
```

自测成功的判定为 `OK`，这个示例输出 `49`。正式判题模式 `batch` 还要提供 `checker` 及以点号索引的 `cases`，各点包含 `input` 与 `answer` 文件路径。worker 提供 csitest 头文件。完整请求示例见[原生集成用例](../judge/test_native.py)。使用评测分包时，可执行文件位于解包目录的 `judge/bin/catsilicide`。

## 复用组件与分发

| 组件        | 上游负责                     | 本项目负责                                         | 许可及部署                                                                                                                                           |
| ----------- | ---------------------------- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| IOI isolate | 隔离进程、资源限制和运行统计 | 组装编译与执行参数、分配 box、管理文件、汇总判定   | GPL-2.0-or-later。评测机单独安装上游 2.7，启动服务并配置 cgroup v2。运行时调用外部程序。[上游许可](https://github.com/ioi/isolate/blob/v2.7/LICENSE) |
| 语言工具链  | 编译或解释各语言程序         | 固定版本、校验下载内容、配置入口并在隔离环境中运行 | 发布包随附安装脚本。GCC、JDK、Kotlin 和 PyPy 分别按上游发行条款提供，实际工具链安装在 Linux 主机。[安装脚本](../judge/install-toolchains.sh)         |

前端依赖和 Node 业务依赖的版本以 [pnpm 锁文件](../pnpm-lock.yaml)为准。界面视觉素材的来源与权属见[站点使用手册](site.md)。

工作台新验题使用自研的 C++20 出题库 csitest，见 [接口与行为对比](testlib-comparison.md)。
