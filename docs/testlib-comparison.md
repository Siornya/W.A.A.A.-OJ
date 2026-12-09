# csitest 出题库与上游 testlib 对比

csitest 出题库是仓库 `csitest/` 下的独立 C++20 库，无需安装第三方库。下文对照项目早期使用的 Mike Mirzayanov testlib 0.9.52，供旧题迁移参考。独立使用时复制新库的 `include/` 目录，源码通过 `csitest.hpp` 统一引入各功能模块。

## 旧接口与迁移目标

| 用途           | 上游 testlib                                                       | csitest                                                                                                 |
| -------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| 输入校验       | `registerValidation(argc, argv)`，读取全局 `inf`，显式 `readEof()` | `validate([](input& in) { … })`，成功返回前自动检查 EOF；也可传入自己的输入流和错误流                   |
| 整数、实数     | `readInt`、`readLong`、`readDouble`、`readStrictDouble`            | `integer("n", 1, 100)`、`real`、`fixed`。整数类型由上下界推导，支持有符号和无符号整数                   |
| 文本和分隔符   | `readToken(pattern)`、`readString`、`readSpace`、`readEoln`        | `token`、`word`（指定字节集合与长度）、`line`、`literal`、`character`、`space`、`newline`               |
| 序列和分组     | 类型专用的 `readInts` 等，支持测试编号和 validator 元信息          | `sequence(n, reader, separator)` 和带标签的 `section(label, check)`；嵌套读取可用于矩阵、边表、多组输入 |
| 跨字段约束     | `ensuref`                                                          | `in.require(condition, message)`；报告带组标签、行号及从 1 开始的字节列号                               |
| 自定义 checker | `registerTestlibCmd`，全局 `inf/ouf/ans`，`quitf/quitp`            | `check(argc, argv, callback)` 提供题目输入、选手输出、标准答案；回调返回 `decision`                     |
| 生成器         | `registerGen`、全局 `rnd`；上游自己的随机序列和参数处理            | `generate(argc, argv, callback)` 提供显式 RNG、参数列表和输出流。最后一个命令行参数是种子               |
| 交互器         | `registerInteraction`、`ouf` 和 `tout`                             | `interact` 提供题目输入、选手回复、发给选手的输出流、标准答案和传给最终 checker 的记录流                |
| 工程集成       | `#include "testlib.h"`                                             | 统一包含 `csitest.hpp`。出题程序由 worker 提供头文件                                                    |

生成器和 validator 共用 `csitest::pattern`。同一个对象可以传给 `rng.next`、`in.token`、`in.line`，也能直接调用 `matches` 完整匹配字节串。匹配允许无上界重复，生成需要有限上界。遇到多个可能的匹配长度时，新库接受任何能匹配完整输入的划分；上游 0.9.52 对重复字符采用贪心匹配。已有显式传入 `std::regex` 的源码仍使用 C++ 正则语义。[用法示例](authoring.md#生成与校验共用模式串)

上游 testlib 0.9.52 的 validator 在默认 Linux 配置下，正常读完合法输入时退出码是 0。通过 `inf` 读到非法输入或 `ensuref` 约束失败时按 `_fail` 退出，默认是 3。csitest 的 `validate` 返回 0 表示合法，1 表示输入未通过校验，70 表示校验器执行时捕获了其他标准异常。两种库使用各自的退出协议。

## 出题工作台的扩展取舍

- **整题计分（scorer）** 由评测 YAML 配置。checker 给出单点结果，评测器按 YAML 中的分组、依赖和计分规则汇总整题得分。
- **Overview（覆盖概览）** 汇总通过输入校验的测试点。对每个具名数值区间和自定义特征分别显示首次命中的点号，供作者决定是否补点。覆盖率不参与判定。
- **Markup（组内输入标记）** 由 validator 在读取一组输入时记录其字节范围。维护者可从整题或单点报告下载本次输入中的指定组。[编写示例](authoring.md#覆盖概览与组内输入)
- **测试集名称（`testset`）** 在 YAML 中配置 `evaluation.testset`。设置随版本冻结，出题程序可读取；它独立于各测试点的得分分组。[配置用法](judging.md)
- **测试文件所属子任务（`--group`）** 在 YAML 中配置。validator 可以按当前测试点的子任务检查额外约束，例如仅对 `small` 组要求 `n ≤ 1000`。csitest 使用 `csitest::group()`，原版 testlib 使用 `validator.group()`。[配置与代码示例](judging.md#按子任务校验输入)

## 出题能力核对

| 出题人需要完成的操作             | 承担位置                        | 验证依据或边界                                                                                                                                                                            |
| -------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 按分布和约束构造数据             | 独立生成库                      | 整数、实数、偏向抽样、排列、集合抽样、定和拆分和模式串。协议测试从生成的文件核对值域、唯一性、总和和种子复现。                                                                            |
| 从网页批量传入命名参数及种子     | 工作台、队列与生成库            | 参数逐项传递；工作台以字符串保存 64 位种子。生成器可检查选项遗漏、溢出和拼写错误。                                                                                                        |
| 校验输入、标注覆盖、提取组内输入 | validator、worker、私有验题报告 | 整数/小数、跨字段约束、文本匹配、精确分隔、范围和特征统计；Markup 读取本次运行的字节。                                                                                                    |
| 判答案、交互、给部分分           | checker、interactor、沙箱       | 12 个内置比较器有逐程序对照；独立出题库支持自定义比较和交互回调。                                                                                                                         |
| 将各点得分合为总分               | 评测 YAML                       | 按组设置分值、聚合和依赖。项目以声明式计分承担 scorer 职责。                                                                                                                              |
| 移植 Polygon 专用题包和工具      | 部分覆盖                        | 工作台提供概览和组内下载。YAML 可给当前数据集命名，四类出题工具读取同一名称。csitest 用 `test_case` 记录输入范围，按调用顺序从 1 开始编号。validator 可按 YAML 子任务名校验每个测试文件。 |

上游 `startTest(i)` 的多文件工作流由工作台目标列表承担。用 `gen 42 > [7, 9]` 运行一次生成器，按顺序将普通文件 `1` 和 `2` 分配给两个点。自研库可用 `write_test(i, callback)` 直接写出这些文件。验题后使用冻结的输入与答案。[多文件示例](authoring.md#一次生成多个测试文件)

上表按功能记录证据。严格输入的换行行为和随机序列的差异见下文。生成器的新接口及调用示例见[出题手册](authoring.md#生成器参数与抽样)。

## 同一道 A+B 的 validator

题面要求一行两个整数，范围均为 `[-10⁹, 10⁹]`，中间一个空格，末行换行可选。

**上游写法**

```cpp
#include "testlib.h"

int main(int argc, char** argv) {
	registerValidation(argc, argv);
	constexpr int limit = 1'000'000'000;
	inf.readInt(-limit, limit, "a");
	inf.readSpace();
	inf.readInt(-limit, limit, "b");
	if (!inf.eof()) inf.readEoln();
	inf.readEof();
}
```

**csitest 写法**

```cpp
#include "csitest.hpp"

int main() {
	return csitest::validate([](csitest::input& in) {
		constexpr int limit = 1'000'000'000;
		in.integer("a", -limit, limit);
		in.space();
		in.integer("b", -limit, limit);
		in.optional_newline();
	});
}
```

输入 `1  2` 时，第二个空格占第 3 列。新库输出 `line 1, column 3 (b): expected a decimal integer` 并返回 1。用 `section("case 2", …)` 包住一组测试时，同一错误会带上 `case 2`。合法输入返回 0；校验器自身的错误（例如上下界写反）返回 70。工作台的“预期非法”工具测试不会把校验器异常或崩溃算作成功。

## 会影响题目结果的差异

- **输入格式**。新库默认严格消费字节，换行默认只接受 LF。调用 `in.allow_crlf()` 后也接受 CRLF。要忽略空白应显式调用 `skip_whitespace()`。整数采用规范十进制写法，拒绝前导加号、前导零和负零。`real` 接受有限十进制数及科学计数法；`fixed` 还约束小数位数，拒绝指数和前导加号。
- **文本边界**。`token` 和 `line` 默认每项最多 32 MiB，作者可显式设置更小或更大的上限。长度、列号和 `word` 的字符集合均按字节计算。普通长字符串可直接用 `word` 线性检查。正则使用标准库引擎，适合有明确长度上限的字段。
- **随机数据**。新 RNG 使用 MT19937-64，整数支持完整的有符号和无符号 64 位区间。均匀抽取使用拒绝采样，洗牌用 Fisher–Yates；相同库版本、种子及调用顺序可复现。直接搬用上游种子会生成另一套数据。已有正式版本从其冻结的输入及答案评测。
- **判定**。新 checker 返回 AC、WA、PE、FAIL 或 POINTS。选手输出读取失败返回 PE，题目输入或答案读取失败返回 FAIL。AC 和部分分在返回前检查选手输出有无多余非空白数据。POINTS 将原始分写入报告文件，赛制 YAML 继续负责分组、计分与可见性。
- **交互**。用 `std::endl` 或 `flush` 发送一轮数据再等回复。交互回调结束时不等待选手通道 EOF；它写入的记录会交给最终 checker。多角色通信仍使用评测器提供的角色文件描述符。
- **版本**。内置 checker 通过名称选择 csitest 实现。草稿中的旧生成器、校验器和参考解需要迁移后再验题。已发布版本使用冻结的测试数据，但新提交与重评会重新编译版本内的自定义 checker 或交互器。升级前应盘点所有仍会被提交、比赛和重评引用的版本，单独处理依赖旧头文件的快照。发布新版只更新当前版本。

## 内置 checker

| 名称                                 | 比较规则                                                                                           |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `fcmp` / `lcmp` / `wcmp`             | 分别逐行比较文本、逐行比较单词、忽略换行比较全部单词                                               |
| `icmp` / `ncmp` / `uncmp`            | 分别比较单个 32 位整数、有序 64 位整数序列、保留重复次数的无序整数序列                             |
| `yesno` / `nyesno`                   | 单个或多个 YES/NO，忽略 ASCII 大小写                                                               |
| `dcmp` / `rcmp4` / `rcmp6` / `rcmp9` | 单个浮点数（精度 1e-6）或有序浮点序列（精度分别为 1e-4、1e-6、1e-9）；按标准答案计算绝对或相对误差 |

新库限定有限浮点数，单值比较器会拒绝含额外字段的标准答案。旧题在升级后重评时也采用这些规则，已有评测记录不会自动重算。28 组逐程序对照覆盖上述 12 种规则的常用 AC、WA 及若干 PE、FAIL；这些用例并不证明所有异常字节串与上游完全等价。

## 迁移前的对照记录

| 验证对象               | 结果                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 独立库                 | macOS / Apple Clang 与本地 Linux ARM64 / GCC 均通过 CTest 的输入校验和四类出题协议测试。                                                                                                        |
| 同一题的两份 validator | 两个平台各比较 44 组 A+B 输入，涵盖边界、整数格式、分隔符、末尾垃圾与缺项，合法性结论一致。另测 CRLF，新库默认拒绝、可按题开启；上游严格模式在这两个平台均拒绝。                                |
| 内置 checker           | 两个平台各跑 12 个上游程序和新实现，迁移验收时的 28 对判定均一致。                                                                                                                              |
| Linux worker           | 本机 Linux ARM64 虚拟机运行真实 isolate，31 项原生集成测试全部通过。覆盖同进程多文件生成、缺文件拒绝、按版本冻结测试集名、选手环境隔离、正式 AC/WA、交互、部分分和历史版本的内置 checker 选择。 |
| 网页业务流程           | 同一虚拟机运行完整 HTTP 验收。涵盖原版 validator 的覆盖统计、按稀疏组号下载与权限隔离，以及生成、非法点拒绝、边界不足拒发、补点发布和正式提交。                                                 |
| 独立使用               | 安装头文件后直接编译 A+B 的四份出题程序，将固定种子生成的输入交给 validator，返回成功。                                                                                                         |

## 运行当前测试

从仓库根目录执行。第一组命令用本机编译器和进程级测试，不需要特权。Linux 真实评测还需要运行中的 isolate、可执行它的账号及 OJ 的工具链。

```sh
cmake -S csitest -B csitest/build
cmake --build csitest/build --parallel 2
ctest --test-dir csitest/build --output-on-failure

cmake -S judge -B judge/build -DCMAKE_BUILD_TYPE=Release
cmake --build judge/build --parallel 2
python3 judge/test_native.py judge/build/catsilicide -v

# 完整 HTTP 验收需要项目 Node 环境与依赖
pnpm exec vp run acceptance
```

[站内 csitest 使用指南](../src/help/csitest.html) · [独立库](../csitest/) · [Linux 真实评测用例](../judge/test_native.py)
