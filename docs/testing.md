# 测试与验收

选择用例时先明确业务后果。工作台布局变化、业务计算出错和保密数据泄露分别由不同层面观察；仓库的用例取舍标准见 [AGENTS.md](../AGENTS.md)。

在 PR 的 **Checks → PR full tests** 查看全量结果。打开、重新打开 PR 或推送新提交时，GitHub 托管的 Ubuntu 24.04 runner 会测试 PR 与目标分支合并后的代码。同一 PR 有新提交时会取消旧运行。流程覆盖下表的验收项目，以及公告和题目选择器的浏览器用例。发行包仅在临时目录验收，生产部署仍由 `main` 的推送触发。

| 要验证的行为                                                    | 从仓库根目录执行                                       | 所需环境                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------- |
| 静态检查、Vue 类型、单测和生产构建                              | `vp run verify`                                        | 项目 Node 和 Vite+ 环境                                             |
| 管理员改码、内外账号注册、改名登录、改密及会话失效              | `vp test run tests/options.test.ts`                    | 先执行 `vp build` 并安装 Chromium；使用临时 SQLite                  |
| 跨区编辑、退出保存、冲突、验题回滚、报告绑定及报名操作          | `vp run test:studio`                                   | 先执行 `vp build` 并安装 Chromium；用临时 SQLite 及测试报告验证事务 |
| 非法输入、错解意外 AC、冻结正式版本、真实提交、多语言和文件提交 | `vp run acceptance`                                    | Linux、原生 worker、固定工具链、isolate                             |
| 从网页注册、出题、复制双语样例到真实提交                        | `vp run browser`                                       | 上述真实评测环境、生产前端和 Chromium                               |
| 比赛公告、队内答复、公开澄清、自动提醒与提问权限                | `vp test run tests/contest-messages.test.ts`           | 先执行 `vp build` 并安装 Chromium，使用临时 SQLite                  |
| 报名、题单可见性、比赛锁题、封榜、Rating 与重评                 | `vp test run tests/contests.test.ts`                   | Linux、Playwright 请求客户端、真实 worker                           |
| 引擎、运行限制、评分、重放及过期清理                            | `python3 judge/test_native.py judge/build/catsilicide` | Linux 原生环境及 Python 3 测试驱动                                  |
| 三人两题赛、断线接管、冷备份恢复后重新提交                      | `vp run test:recovery`                                 | Linux 原生环境及 tar                                                |
| 发布产物解包、Web 建库及独立评测                                | `bash tests/release.sh "$packages"`                    | Linux，已构建整包与分包。生成方法见[发布与部署](releases.md)        |

首次运行浏览器用例前执行 `vp exec playwright install chromium --only-shell`。集成用例建立一次性测试账号和站点。手工验收可使用单独的 `OJ_HOME`，Web、管理命令与 worker 共用该路径。

完成前端构建、Chromium 安装和展示服务构建后，执行 `vp test run --tags-filter integration`。Linux 真实评测用例使用 `vp test run --tags-filter judge --no-file-parallelism` 顺序运行。单独启动浏览器验收站点可用 `vp run browser:serve`。

## 可以手算的结果

- 普通题使用[整数平方](authoring.md)。非法输入应指出点号，漏掉零时错解仍 AC、发布被拒绝。补零后预期 WA，正确解 AC，发布后用选手账号提交能得到同样的实际判定。
- 三人赛按第 10 分钟 WA、第 25 分钟首次 AC、第 30 分钟再次 AC 提交。队伍解出一题，罚时应为 25 + 20 = 45 分钟；赛后练习只更新个人题单。
- 恢复用例强制中断已开始运行的 worker，让新 worker 接管同一提交，再从冷备份启动另一份站点。原账号、题目、判定和榜单可读取，恢复后的新提交应 AC。

本地 Linux ARM64 已覆盖真实评测、整包与分包，以及进程中断后的恢复。GitHub 托管 x86-64 标签工作流、公网部署和整机断电恢复属于不同的验收环境。
