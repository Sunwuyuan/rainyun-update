# RCA Update

通过 ZeroCat OAuth 登录，管理多把雨云密钥，按项目配置每日升级或 Magpie 发版后升级。平台采用 Vue 3、Vuetify、Node.js 和 SQLite。

## Docker Compose

复制 `platform/.env.example` 到 `platform/.env`，配置 `PUBLIC_ORIGIN`、ZeroCat 应用凭据，并用 `openssl rand -base64 32` 生成 `KEY_ENCRYPTION_KEY`。OAuth 回调为站点地址加 `/auth/callback`。复制根目录的 `.env.example` 为 `.env`，填写发布器的雨云凭据与模板 ID；只部署控制台时可将该文件留空并在下面命令末尾指定 `console`。

```sh
docker compose pull
docker compose up -d
```

将 HTTPS 反向代理或 Cloudflare Tunnel 指向 `http://127.0.0.1:4381`。Compose 使用命名卷保存账户数据库、发布记录和发布器状态。备份账户数据库时一并保存加密密钥。更换容器版本可设置 `UPDATE_IMAGE=ghcr.io/sunwuyuan/rainyun-update:版本号` 后重新拉取并启动。

推送到 `main` 会发布 commit SHA 和 `main` 镜像。推送 `v1.2.3` 格式的 Git 标签会发布对应的 `1.2.3` 镜像并创建 GitHub Release。镜像构建包含测试及前端打包。

## Magpie 发布器

Node.js 22，零 npm 依赖。本机 systemd 定时器每分钟检查 `yetone/magpie` 的正式发行版。首次从当时的正式版开始。同步器分页补查上次运行以来的发行记录，确认 GHCR 对应标签可拉取后，将雨云版本请求保存到 `releases/<版本号>.json`。这些文件沿用模板 8194 的容器命令、服务、卷和安装选项。`data/` 保存待处理和已发布记录。

发布使用雨云创建模板版本及公开版本接口，回读镜像标签和公开状态后才记为成功。实测雨云对创建接口返回 `30093` 时，程序保留待办，每小时重试，期间继续生成新版本文件。此时模板所有者可在雨云官网「云应用 → 应用模板」中给 Magpie 添加对应版本，按生成文件填写配置并开启版本公开。应用商店上架审核由雨云处理。

在项目目录运行以下命令。

```sh
npm start                         # 单次同步
npm run versions                  # 查看雨云已公开的固定版本
npm run upgrade -- 85621 0.1.5150  # 示例，版本须已出现在上面的列表中
systemctl list-timers magpie-rainyun.timer
journalctl -u magpie-rainyun.service -n 20
```

也可在雨云应用管理页为已安装的 Magpie 选择可用更新。旧版 `latest` 安装能否直接升级取决于雨云给该实例提供的可用升级列表。

### 无法保存配置时如何修复 `/config` 权限

如果无法保存设置，或日志中出现 `/config` 下的 `permission denied`，请在雨云项目的「文件管理」中找到当前 Magpie 应用的 `magpie-config` 目录。模板将它挂载到容器内的 `/config`。

1. 打开该目录的权限设置。Magpie `0.1.5155` 使用 UID `65532`、GID `65532` 运行。将目录所有者和所属组设为 `65532:65532`，给所有者读、写、进入目录的权限（`rwx`，仅所有者访问时为 `700`）。
2. 如果目录中已有配置，检查报错路径上的子目录及文件。子目录需要所有者可读、写、进入，配置文件需要所有者可读写。只调整此应用的配置目录。如果面板只能修改权限位、不能修改所有者，请让有项目卷管理权限的管理员调整归属。
3. 重启 Magpie，保存一项设置，再次重启后确认设置仍然存在。

迁移时将项目放在 `/root/magpie-rainyun`，从 `.env.example` 创建权限为 `600` 的 `.env`，填写两个平台各自的凭据。复制 `deploy/` 下的 service 和 timer 到 `/etc/systemd/system/`，执行 `systemctl daemon-reload` 和 `systemctl enable --now magpie-rainyun.timer`。其他安装路径需相应修改 service。同步只会写模板版本，实例升级由用户发起。
