# RCA Update

Node.js 22.23、PostgreSQL、Vue 3 和 Vuetify 3。每个 ZeroCat 账户可以连接多把雨云密钥，按项目配置每个实例的更新方式。用户退出后，服务端继续执行规则。新版密钥需具有项目、应用及模板读取权限，以及应用升级权限。

## 运行

在本目录执行 `npm ci` 和 `npm run build`。复制 `.env.example` 为 `.env`，用 `openssl rand -base64 32` 生成加密密钥，填入 `KEY_ENCRYPTION_KEY`。将 `DATABASE_URL` 指向本机 PostgreSQL 的专用数据库，并单独备份加密密钥。从旧版升级时，先停止控制台，再执行 `node --env-file=.env migrate-sqlite.js /path/to/platform.sqlite`，导入脚本在同一事务内核对数据。运行 `npm start` 后，服务监听 `127.0.0.1:4381`。

在 ZeroCat 账户的 OAuth 应用管理中注册应用，权限为 `user:read`。`PUBLIC_ORIGIN` 填用户实际访问的站点地址，注册地址为该地址加 `/auth/callback`。客户端凭据仅配置在服务端。生产站点通过 HTTPS 反向代理到上述端口。

## 更新

GitHub 登录使用独立的 OAuth App。将 Homepage URL 设为 `PUBLIC_ORIGIN`，Authorization callback URL 设为 `PUBLIC_ORIGIN/auth/github/callback`，并在控制台服务环境中设置 `GITHUB_CLIENT_ID` 和 `GITHUB_CLIENT_SECRET`。使用 Compose 时运行 `docker compose up -d --force-recreate console` 载入新配置。GitHub 登录仅读取公开用户资料；GitHub 与 ZeroCat 身份各自管理密钥和规则。

定时更新按用户选择的 IANA 时区每天检查一次。服务重启会补查到期规则。雨云模板发布顺序用于确定目标版本，雨云校验具体实例的升级兼容性。升级请求的受理状态在应用列表中显示，刷新可读取实际安装版本。

Magpie 发布器与平台共享 `RELEASE_FEED` 路径。发布器在确认模板 8197 的版本公开后，原子写入版本号和 Release ID。服务监听文件变更，重启或错过通知时从文件补查。每次按最新公开版本更新。其他模板支持定时更新。

本机服务使用 `/etc/rainyun-console.env` 和 `/var/lib/rainyun-console`。配置 OAuth 后执行 `systemctl restart rainyun-console`。测试命令为 `npm test`。
