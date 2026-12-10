# 运行与恢复

源码部署的默认目录为仓库下的 `instance/`。随仓库提供的 systemd 单元使用 `/var/lib/waaa-oj`，站点监听 `127.0.0.1:18080`，反向代理对外提供 HTTPS。发布包、Nginx 和首次管理员配置见[部署说明](releases.md)。

## 运行参数

| 参数                  | 读取位置                            | 默认值及作用                                                                              |
| --------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `OJ_HOME`             | Web、管理员命令、源码 worker 启动器 | `instance/`，相对于进程工作目录；生产建议使用绝对路径。直接运行原生 worker 时由命令行传入 |
| `PORT`                | Web、Vite API 代理                  | `8080`；配套 Web 单元设置为 `18080`                                                       |
| `OJ_JUDGE`            | 源码 worker 启动器、真实评测验收    | 仓库下的 `judge/build/catsilicide`                                                        |
| `OJ_RETENTION_DAYS`   | 原生 worker                         | `30` 天，可设 0–36500；影响原始材料、可重放期限及过期清理                                 |
| `OJ_BOX_QUOTA`        | 原生评测器                          | 缺省由评测环境决定；配置值为 `块数,文件节点数`，需要 box 文件系统支持配额                 |
| `OJ_SELFTEST_METRICS` | Web                                 | 设为 `1` 才向用户展示自测的运行指标                                                       |

## 排查一次提交

1. **网页打不开**。在服务器本机请求 `curl -fsS http://127.0.0.1:18080/api/`，先确认 Web 能返回页面数据，再检查反向代理。源码默认端口改用 8080。
2. **提交一直排队**。检查 Web 和 worker 的数据目录、worker 状态与日志。每个数据目录只运行一个原生 worker。worker 中断后，会重新排队处理被打断的任务；等待恢复时可继续通过 Web 查询原提交编号。
3. **判定为 JE**。记录提交号、评测号、题号和所用版本，检查 isolate 服务、固定编译器路径、可用磁盘空间及 worker 日志。材料保留期间，使用同一工具链和 `artifacts/judgement-*/request.json` 在新的结果目录重放；按目标评测号选择材料。源码、标准答案和执行文件仅供有权维护者在服务器读取。
4. **重评返回材料到期**。原判定和历史编号继续可查；原始材料到期后无法直接重评。检查保留天数以及是否有到期前保存的完整备份。

```sh
systemctl status waaa-web.service catsilicide.service isolate.service
journalctl -u waaa-web.service -u catsilicide.service -n 100 --no-pager
```

## 停服备份与恢复演练

备份窗口内停止 Web 和 worker，两者都停止后打包整个 `OJ_HOME`。目录包含数据库、可能存在的 WAL 文件、隐藏点与答案、评测材料和会话签名密钥。归档应存放在仅管理员可读的位置。

以下为配套 systemd 部署的冷备份示例，备份目录位于持久目录之外。脚本退出时重新启动原服务。

```sh
sudo bash -e <<'SH'
umask 077
install -d -m 700 /var/backups/waaa-oj
staging=$(mktemp /var/backups/waaa-oj/.partial-XXXXXXXX)
archive=/var/backups/waaa-oj/site-${staging##*-}.tar
systemctl stop catsilicide.service waaa-web.service
trap 'systemctl start waaa-web.service catsilicide.service' EXIT
tar -C /var/lib/waaa-oj -cf "$staging" .
tar -tf "$staging" > /dev/null
mv "$staging" "$archive"
echo "$archive"
SH
```

恢复演练使用独立空目录，按归档恢复文件权限，并确保测试 Web 与 worker 都指向恢复副本。先以原账号登录，检查题库和历史榜单，再用已知解提交一次带有落盘测试数据的题。只有新提交得到预期判定，才验证了恢复后的程序能够读取数据库之外的输入和答案。仓库提供一次性临时站点演练，用于复现上述检查。 [恢复验收脚本](../tests/recovery.test.ts) · [测试命令](testing.md)

在独立 Linux 测试机上，可按以下步骤实际打开备份副本。使用有权读取归档的服务账号，先进入与归档对应版本的整包解压目录，将 `archive` 设为实际备份文件。两个进程应使用同一个恢复目录；选择一个空闲的测试端口。

```sh
archive=/path/to/site-backup.tar
restored=$(mktemp -d)
tar -xf "$archive" -C "$restored"
printf '%s\n' "$restored"
OJ_HOME="$restored" PORT=18081 oj/bin/node oj/server/web.ts
```

保留 Web 终端，在第二个终端回到同一解包目录，用刚才打印的路径运行 `judge/bin/catsilicide worker /实际恢复目录`，浏览器访问回环地址的 18081 端口。正式恢复前还应核对归档时间、可执行程序版本和目标服务账号对持久目录的读写权限。

## 比赛滚榜与公布成绩

创建比赛时填写赛末封榜分钟数，定时解封可留空。封榜期间选手查看公开榜和本队成绩，管理员在比赛榜单查看实时排名。封榜持续到设定时间或管理员赛后点击“立即解封并公布最终榜”。解封同时开放该场成绩用于 Rating 结算。升级前已经结束的比赛保留已公布状态。

### C++ 现场展示服务

展示服务可以部署在另一台机器。OJ 通过 Contest API 发布比赛数据，展示机上的 C++ 进程计算榜单，并将导播进度存入自己的 `presentation.sqlite`。原先使用 OJ 内置投屏页的场地，需将投屏书签换成展示服务的地址。导播在展示服务上打开 `/director`，投屏打开 `/screen/main` 或 `/screen/side`。[两台主机的配置、启动与网络恢复](../presentation/README.md)

从源码运行时，在安装前端依赖后执行以下命令。Linux 构建需要 C++17、CMake、pkg-config、SQLite、libcurl 和 ICU 开发包；macOS 使用系统 SDK。首次配置会下载并校验固定版本的头文件。

```sh
cmake -S presentation -B presentation/build -DCMAKE_BUILD_TYPE=Release
cmake --build presentation/build --parallel
vp build
set -a
. /私有目录/presentation.env
set +a
presentation/build/oj-presentation "$OJ_CONTEST_URL" ./instance/display-state dist 18110
```

### 使用 ICPC Tools Resolver

1. 比赛结束且全部提交评测完成后，使用管理员会话访问 `/api/contests/<比赛ID>/event-feed.ndjson`，保存文件到投屏电脑。文件包含当前有效判定和封榜后的赛果。
2. 解压官方 Resolver，在该目录运行 `./resolver.sh /绝对路径/event-feed.ndjson`。Windows 使用 `resolver.bat`。投影连接到第二显示器时可追加 `--display 2`。
3. 要在颁奖时展示奖牌、首解或自定义奖项，可先在官方 Award Generator 中载入该文件，配置并保存含奖项的事件流，再用 Resolver 播放。多屏同步时按官方分布式流程把事件流提供给 Contest Data Server，由主持端控制各展示端。

[ICPC Tools Resolver 操作手册](https://tools.icpc.global/docs/Resolver.pdf) · [DOMjudge 对接 ICPC Tools 指南](https://github.com/DOMjudge/domjudge/wiki/Connecting-the-ICPC-Tools-with-DOMjudge)

### 使用官方导播台和投屏客户端

赛中由 Contest Data Server（CDS）连接 OJ。每台投屏电脑运行 Presentation Client，导播电脑运行 Presentation Admin。导播可以让主屏显示实时榜单、侧屏显示倒计时，再分别切换。现场只需要知道 CDS 的地址和各自的账号。选手从比赛页照常查看榜单。

1. 从 ICPC Tools 下载同一版本的 CDS、Presentation Client 和 Presentation Admin，分别解压到相应机器。本项目用官方 2.7.1470 做过联调。以下示例使用 Linux 或 macOS；Windows 客户端对应脚本为 `client.bat` 和 `presAdmin.bat`。 [CDS](https://tools.icpc.global/cds) · [展示客户端](https://tools.icpc.global/pres-client) · [导播台](https://tools.icpc.global/pres-admin)
2. 在 **OJ 服务器**的应用目录，以有权读取该站点数据的服务账号生成配置。示例中比赛 ID 为 1，OJ 与 CDS 同机，OJ 使用配套服务的 18080 端口。第三个参数是尚不存在的私有目录。分机部署时，将 OJ 地址换成 CDS 可达的 HTTPS 地址，追加第四个参数指定 CDS 主机上已创建、服务账号可写的比赛数据目录绝对路径。

    ```sh
    OJ_HOME=/var/lib/waaa-oj node server/setup-presentations.ts 1 http://127.0.0.1:18080 /var/lib/waaa-oj/cds-1
    ```

3. 对于新解压的 CDS，将生成的 `cdsConfig.xml` 和 `accounts.yaml` 复制到 `wlp/usr/servers/cds/config/`，保留发行包自带的 `present/`。让 CDS 服务账号可以读取配置和写入比赛数据目录。已有 CDS 的场地请将对应的比赛、账号和 domain 配置合并到原文件。OJ 上游凭据只供 CDS 读取本场数据。导播和投屏密码在生成的 `accounts.yaml` 中。CDS 会以观众身份对外提供该场数据，内部比赛应限制场地网络访问。
4. 在 CDS 解压目录运行 `wlp/bin/server run cds`。默认 HTTPS 端口为 8443，HTTP 端口为 8080。若 8080 已被同机 OJ 使用，可以先调整 `wlp/usr/servers/cds/server.xml` 中的 `httpPort`。访问 `https://cds.example.org:8443/api/contests/1/scoreboard` 确认比赛和队伍。通过反向代理时，为 OJ 上游的 `/icpc/api/` 放行持续输出的 HTTP 流，为 CDS 转发客户端的 WebSocket 连接。
5. 在投屏机的客户端目录、导播机的导播台目录分别启动以下命令。将域名和密码替换为现场值。投屏电脑可用 `--display 2` 选择第二显示器。多台投屏机用 `--name` 标出位置。

    ```sh
    ./client.sh https://cds.example.org:8443/api/contests/1 screen "$SCREEN_PASSWORD" --name "主屏"
    ./presAdmin.sh https://cds.example.org:8443 director "$DIRECTOR_PASSWORD"
    ```

6. 导播在 Presentation Admin 中选中目标客户端，选择 Scoreboard 或 Countdown 并应用。封榜后大屏显示新提交的待判状态，OJ 公布成绩后 CDS 会更新最终名次。颁奖时要在正式公布前逐题揭晓，使用上一节的裁判导出加载 Resolver。
