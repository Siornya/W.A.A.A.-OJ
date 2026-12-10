# Web 接口

这些接口供同源 Vue 页面使用。下表路径均相对于 `/api`。例如浏览器访问 `/p/1000` 加载应用，Vue 再请求 `GET /api/p/1000` 取得题面。页面响应形如 `{ page, data, user, token }`，其中 `data` 依页面而异；文件下载和结果数据接口使用各自的响应格式。字段定义见[页面类型](../src/types/page.ts)。

## 会话与表单

首次 GET 页面会建立会话。客户端应保留 Cookie，每次登录或更换会话后从页面响应读取当前 `token`。普通 POST 使用 URL 编码或 multipart 表单，将令牌放入 `token` 字段。流式单点和答案文件上传改用 `X-CSRF-Token` 请求头。普通表单成功后常返回 303 及目的地址，工作台可用 `response=json` 取得 JSON。权限由服务端检查。

## 常用路由

| 操作       | 方法及路径                                                                                                      | 行为                                                                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 账号       | GET/POST `/account/register`、`/account/login`，POST `/account/logout`                                          | 注册表单提供 `name`、`password`、`invite`。账号范围由邀请码决定                                                                          |
| 选项与授权 | GET `/options`，POST `/options/profile`、`/options/username`、`/options/password`、`/options/invites`、`/admin` | 改密提交 `currentPassword`、`newPassword` 和 `confirmPassword`，成功后重新登录。管理员更新自己的两个邀请码时一并提交新值和页面读取的原值 |
| 题库与练习 | GET `/problems`、`/p/:pid`、`/p/:pid/submit`，POST `/p/:pid`                                                    | 提交来源可为粘贴代码或上传文件，表单携带 `version`；自测使用 `operation=selftest` 和自定义输入，当前请求直接返回输出或错误               |
| 结果       | GET `/submit/:number`、`/jobs/:jid`、`/history`，POST `/submit/:number/rejudge`                                 | 正式提交按全站提交号查询，工作台报告使用 `/jobs/:jid`。重评要求维护权限及可用材料                                                        |
| 评测状态   | GET `/jobs/:jid/state`、`/jobs/:jid/events`                                                                     | 提交结果页在评测中使用的轻量状态查询与 SSE 状态推送；权限与 `/jobs/:jid` 一致，事件流最长 10 分钟                                        |
| 出题       | GET `/studio`、`/studio/:pid`，POST `/problems`                                                                 | 列出可维护题目、读取工作台或新建草稿                                                                                                     |
| 数据与附件 | POST `/studio/:pid/points`；GET `/p/:pid/attachments/:version/:digest`                                          | 上传流式输入/输出；选手只能下载可访问正式版本公开的附件                                                                                  |
| 答案题     | GET `/p/:pid/inputs/:version/:key`，POST `/p/:pid/answers/:version`                                             | 下载公开输入，上传按点命名的答案或 ZIP，成功后返回任务 ID `job` 和正式提交号 `submissionNumber`                                          |
| 队伍与题单 | GET/POST `/teams`、`/teams/:tid`、`/lists`、`/lists/:lid`                                                       | 队伍动作通过 `action` 区分；编辑题单携带 `rev` 防止覆盖                                                                                  |
| 比赛       | GET/POST `/contests`，GET `/contests/:cid`，POST `/contests/:cid/register`                                      | 创建、查询、报名；访问比赛中的题面和提交入口携带 `?contest=:cid`                                                                         |
| 报名管理   | GET `/contests/:cid/registrations`，POST `/contests/:cid/registrations/:entry`                                  | 管理员使用 `action=approve` 或 `cancel`                                                                                                  |

## 工作台的一次写入

`/studio/:pid` 使用稳定的草稿 ID，`/p/:pid` 使用首次发布时分配的题号。删除未发布草稿使用 POST `/studio/:pid/delete`，携带当前 `rev` 和令牌。工作台的 `data.canEdit` 表示当前用户能否编辑。管理员可读取他人题目的完整工作台，只有创建人可以修改草稿。工作台的 `data.p.rev` 是检测并发修改的保存标记，`data.p.revision` 是提交整题验题的修订号。首次验题前修订号为 0。

以「修改题面后验题」为例，保留同一会话并使用以下顺序。

1. GET `/studio/:pid`，记录 `data.p.rev`。编辑各区时保留未提交内容。
2. 以 `action=statement`、`rev`、两种语言的题面字段及令牌 POST 到 `/studio/:pid?edit=stage&response=json`。响应中的 `stage` 标识这一份完整的临时草稿，后续编辑通过查询参数 `stage` 以前一份为基础。上传程序使用 `/studio/:pid/program`。
3. POST 到 `/studio/:pid?stage=临时标识&response=json`，表单携带 `action=verify`、原 `rev`、`request` 和令牌。每次独立操作生成新 UUID，网络重试沿用原操作及 UUID，成功响应的 `destination` 指向验题任务。
4. GET 对应作业直至完成。验题通过后，使用最新草稿修订和报告号，以 `action=publish`、`rev`、`report` POST 到工作台。仅保存退出使用 `action=commit`；调试一个点使用 `action=trial`，并提供点号 `point`，运行全部参考解。

409 冲突时保留本地输入，重新核对服务器草稿，避免用新修订号直接重发旧表单。接口的完整调用示例见[工作台回归](../tests/studio.test.ts)和[真实 HTTP 验收](../tests/acceptance.test.ts)。

## 其他读取入口

| 路径                                   | 用途及范围                                                                                                                                    |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| GET `/`、`/help`                       | 首页与帮助页面数据；站内帮助正文随前端构建                                                                                                    |
| GET/POST `/profile`                    | 读取个人资料、进度与参赛记录，更新个人资料                                                                                                    |
| POST `/p/:pid/access`                  | 管理员设置已发布题目的难度、标签和开放范围，比赛可锁定开放范围                                                                                |
| GET `/studio/:pid/preview?lang=en`     | 创建人或管理员预览草稿                                                                                                                        |
| GET `/studio/:pid/points/:id/:part`    | `part` 为 `in` 或 `out`。传入基础 `rev`，也可指定临时 `stage`。普通上传或导入点可下载，`preview=1` 返回限长预览；生成点需通过验题查看实际数据 |
| GET `/studio/:pid/attachments/:digest` | 在工作台读取草稿公开附件                                                                                                                      |
| GET `/jobs/:jid/data`                  | 供有权限的维护者读取已验证的点数据                                                                                                            |
| GET `/jobs/:jid/markup/:point/:group`  | 题目维护者按报告、测试点和组号下载原始输入片段。材料过期返回 410，组号不存在返回 404。                                                        |
