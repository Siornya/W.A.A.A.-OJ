# 发布与部署

推送到 `main` 会运行检查、构建和打包测试，通过后直接将本次构建的整包部署到生产站，无需版本标签。生产部署串行执行。如果等待期间 `main` 已更新，旧提交会跳过上线。其他分支的推送会运行检查并编译评测器。

推送版本标签（如 `v1.2.3` 或 `v1.2.3-rc.1`）会创建同名 GitHub Release，一次提供下面五个包及各自的 SHA-256 校验文件。带预发布标识的版本会标记为预发布。整站和 OJ 跟随标签版本，CatSilicide 和 csitest 的包名分别取自 [judge/CMakeLists.txt](../judge/CMakeLists.txt) 和 [csitest/CMakeLists.txt](../csitest/CMakeLists.txt) 中的 `project(... VERSION ...)`。准备发布时，在标签指向的提交里更新需要升版的组件。旧式 `-split` 标签已停用。

## 使用发布包

在下载目录用 `sha256sum -c 文件名.tar.gz.sha256` 校验，用 `tar -xzf 文件名.tar.gz` 解包。

- `waaa-linux-x64.tar.gz` 包含 `oj/` 和 `judge/`。Web 和 worker 需要能访问同一个本地 SQLite 数据目录与测试文件。
- `waaa-oj-linux-x64.tar.gz` 包含 Vue 构建结果、业务服务、Node 和生产依赖。运行 `OJ_HOME="$PWD/data" oj/bin/node oj/server/web.ts`，默认监听 127.0.0.1:8080。使用相同的 OJ_HOME 运行 `oj/bin/node oj/server/admin.ts 用户名` 可授予管理员权限。已有账号保留原密码，新账号从标准输入设置密码。单开 Web 可用题库及业务页面，评测作业等待 worker。
- `catsilicide-<版本>-linux-x64.tar.gz` 包含原生程序、csitest 出题库、评分模板及工具链安装脚本。独立评测可运行 `judge/bin/catsilicide request.json 新的结果目录`。与 Web 配合时运行 `judge/bin/catsilicide worker "$PWD/data"`。
- `csitest-<版本>.tar.gz` 是平台无关的 C++20 出题库源码包，内含头文件、内置 checker 的规则和命令行入口、CMake 工程、用法和测试。解包后可直接将 `csitest/include` 加入头文件路径，或执行 `cmake -S csitest -B build && cmake --build build && (cd build && ctest --output-on-failure)`。

从随包提供 testlib 的版本升级时，先核对草稿和历史版本中的出题程序。验题会编译草稿源码，正式提交和重评会编译绑定版本中的自定义 checker 及交互器。迁移办法与行为差异见[出题程序迁移说明](testlib-comparison.md#会影响题目结果的差异)。

- `waaa-presentation-linux-x64.tar.gz` 包含独立展示程序、Vue 投屏和导播页面及部署说明。展示机通过 HTTPS 连接 OJ，将分屏和滚榜进度保存在自己的状态目录。整站和 OJ 包中也附带展示二进制。

在 OJ 应用目录运行 `OJ_HOME=/实际/OJ数据目录 bin/node server/setup-presentations.ts --native 1 https://oj.example.org /新的私有配置目录`，安全传输生成的 `presentation.env`。在展示机加载其中的环境变量后运行 `bin/oj-presentation "$OJ_CONTEST_URL" ./state dist 18110`。[独立展示服务运行手册](../presentation/README.md)

独立评测示例，在解包目录下执行。先完成下一节的评测机运行环境配置。

```sh
printf '#include <stdio.h>\nint main(void){puts("42");}\n' > main.c
printf '0\n' > input.txt
printf '%s\n' '{"mode":"selftest","language":"c","time":1,"memory":128,"source":"main.c","input":"input.txt"}' > request.json
judge/bin/catsilicide request.json result
```

## cafe 首次准备

1. 将 `oj.siornya.cafe` 的 DNS 指向服务器。安装 Nginx、Certbot、curl 和 Ubuntu 运行库（`libsqlite3-0 libyaml-cpp0.8`）。在启用 cgroup v2 的主机安装 IOI isolate 2.7 并启动 `isolate.service`。按项目 README 安装编译工具与 `judge/install-toolchains.sh`，保留系统 GCC 和原有 Node。Web 使用包内 Node。
2. 将下列命令从含 `deploy/` 的项目目录执行，使用管理员账号安装服务，`deploy` 为 cafe 的 SSH 部署用户。服务账号运行应用，部署账号负责切换版本，数据库保存在独立的 `/var/lib/waaa-oj`。先用 Certbot 为该域名签发证书。Nginx 配置单独保存在 cafe 的 `~/.config/waaa-oj/nginx/`。首次签发使用该目录中的 HTTP 临时配置，取得证书后切换为正式配置。

```sh
getent passwd waaa >/dev/null || sudo useradd --system --user-group --home-dir /var/lib/waaa-oj --shell /usr/sbin/nologin waaa
sudo install -d -m 755 -o deploy -g deploy /var/www/oj /var/www/oj/releases
sudo install -m 644 deploy/waaa-web.service deploy/catsilicide.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable waaa-web.service catsilicide.service

sudo install -d /var/www/letsencrypt
sudo install -m 644 "$HOME/.config/waaa-oj/nginx/oj-http" /etc/nginx/sites-available/oj
sudo ln -sfn /etc/nginx/sites-available/oj /etc/nginx/sites-enabled/oj
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/letsencrypt -d oj.siornya.cafe
sudo install -m 644 "$HOME/.config/waaa-oj/nginx/oj" /etc/nginx/sites-available/oj
sudo nginx -t && sudo systemctl reload nginx
```

3. 使用 `sudo visudo -f /etc/sudoers.d/waaa-deploy` 授予部署用户重启这两个单元的权限，例如 `deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart waaa-web.service catsilicide.service`。更新 Nginx 或 unit 模板时由管理员重新安装并校验。
4. 在 OJ 仓库的 GitHub Actions Secrets 中配置 `SERVER_HOST`、`SERVER_USER` 和 `SERVER_SSH_KEY`。使用非 22 端口时还需配置 `SERVER_PORT`。这四项与 cafe 部署工作流同名，SSH 和 SCP 均使用 `StrictHostKeyChecking=no`。`SERVER_HOST` 填写 runner 能直连的主机地址。
5. cafe 上的 `/srv/waaa-oj-deploy/activate.sh` 由站点管理员维护，SSH 部署用户需要能读取它。工作流在 `/var/www/oj/releases/` 下本次发布的目录中调用该脚本，校验并解包，切换 `current`，重启服务并检查 Web 和 worker。升级前备份持久目录。健康检查失败时脚本尝试切回上一个程序目录。初次上线后以 waaa 账号初始化管理员。

```sh
sudo -u waaa env OJ_HOME=/var/lib/waaa-oj /var/www/oj/current/oj/bin/node /var/www/oj/current/oj/server/admin.ts admin
```

## 本地验收发布包

在已安装项目工具链、isolate 和语言运行时的 Linux 评测机上构建前端和原生评测器后，使用一个新的输出目录运行以下命令。验收会分别解包启动 OJ 和执行 C 程序，比对整包与两个运行分包的内容，并从独立源码包构建和测试出题库。

```sh
packages=$(mktemp -d)
cmake -S presentation -B presentation/build -DCMAKE_BUILD_TYPE=Release
cmake --build presentation/build --parallel
bash deploy/package.sh "$packages"
bash tests/release.sh "$packages"
```
