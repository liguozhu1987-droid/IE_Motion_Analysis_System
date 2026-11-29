# IE Motion Analysis System：Keycloak 服务器接入指南

> 状态基准：2026-11-29。本文是待实施的服务器配置手册，不表示已连接 Keycloak 或已部署。
> 页面入口与 OIDC 回调目标均为 HTTPS `iame.ap.inalfa.local:8092`；目标 Windows 主机 `172.26.2.203` 上的端口、证书和 IIS/ARR 绑定仍须现场核验。
> OIDC 启用及自动建档涉及生产认证与本地用户表写入；须先取得相应书面授权。

## 1. 当前实现与目标拓扑

应用已经实现 OIDC Authorization Code + PKCE S256、Discovery/JWKS 的 RS256 ID Token 验证、准入组校验，以及成功后签发本系统原有 JWT。OIDC 在当前仓库 `app/api/.env` 中关闭，目标服务器运行时配置尚未核验。

```text
浏览器
  ├─ HTTPS https://iame.ap.inalfa.local:8092/  ── IIS/ARR ──> http://127.0.0.1:3001/
  └─ HTTPS https://iame.ap.inalfa.local:8092/api/auth/oidc/callback
                                                       └────> 同一 API 进程
API ── HTTPS ──> https://sso.ap.inalfa.local/realms/inalfa
```

| 项目 | 目标值 | 说明 |
|---|---|---|
| Windows 主机 | `172.26.2.203` | 目标主机访问需恢复后现场核验 |
| 页面根地址 | `https://iame.ap.inalfa.local:8092` | `WEB_BASE_URL`、`ORIGIN` 使用此值 |
| OIDC 回调 | `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback` | 必须与 Keycloak URI 和 `AUTH_OIDC_REDIRECT_URI` 逐字相同 |
| Keycloak issuer | `https://sso.ap.inalfa.local/realms/inalfa` | 无尾斜杠；应用会校验 discovery issuer |
| API 内部监听 | `127.0.0.1:3001` | 应用默认值；若服务器实际配置不同，ARR 目标和 `.env` 必须一致 |
| OIDC 状态 | 仓库 `.env` 为关闭 | 先完成平台配置和验收，再经授权启用 |

`8092` 目前是选定的目标端口，尚未确认空闲。不要在端口检查和 IIS 绑定完成前把该地址当作可用的生产入口。

## 2. 执行前核对

在目标服务器上，以只读方式检查端口、IIS 绑定、DNS 和证书：

```powershell
Get-NetTCPConnection -LocalPort 8092 -ErrorAction SilentlyContinue
netstat -ano | findstr :8092
Import-Module WebAdministration
Get-WebBinding -Protocol https -Port 8092
```

- 确认 `iame.ap.inalfa.local` 解析到目标主机。
- HTTPS 证书必须包含该 DNS 名称的 SAN，且客户端与服务器均信任证书链；不要关闭证书校验。
- 如果 8092 已被其他进程或 IIS 站点占用，停止配置并重新确认端口，不要终止未知进程。
- 项目 API 默认 `PORT=3001`、`HOST=127.0.0.1`。公网只开放 IIS HTTPS 8092，不直接开放 Node 3001。
- 保持单一 API 进程。OIDC `state` 与一次性 OTK 当前存于进程内存，多实例可能令登录发起与回调落到不同实例而失败。

## 3. IIS / ARR 配置

1. 在 IIS 建立 HTTPS 8092 绑定，主机名为 `iame.ap.inalfa.local`，选择上述企业证书。
2. 启用 URL Rewrite 与 ARR 代理，将 `/`、`/api/*` 和 SPA 路由统一转发到 `http://127.0.0.1:3001/`。保留 Host；Node 进程仍只绑定回环。
3. URL Rewrite 将 `X-Real-IP` **覆写**为 `{REMOTE_ADDR}`，不要 append 用户请求携带的同名头。`.env` 使用 `CLIENT_IP_HEADER=x-real-ip` 与回环代理白名单。
4. 该应用显式关闭 Express `trust proxy`。不要为了 OIDC 打开 `trust proxy`；生产回调通过固定 `AUTH_OIDC_REDIRECT_URI` 设置，不依赖转发头推导。
5. 确认外部访问页面、静态资源、`/api/health` 均经 8092 工作；内部 `http://127.0.0.1:3001/` 不对外开放。

## 4. Keycloak realm 与准入组

使用已有 realm `inalfa`，issuer 保持：

```text
https://sso.ap.inalfa.local/realms/inalfa
```

本系统现有 OIDC 决策 D8 的默认 client/group 是 `ie-platform` / `app-ie`。参考指南另建议 `iep-prod` / `app-iep`；为避免更改已实现约定，以下步骤采用现有 `ie-platform` / `app-ie`。若平台方决定改用指南命名，必须同时修改 `.env` 的 Client ID 与 Required Group，不可只改 Keycloak 一侧。

1. 在 `inalfa` realm 建立顶层组 `app-ie`，不要置于部门子组下。
2. 按业务批准的首批名单添加组成员；此组是应用准入条件，不是本地 RBAC 角色来源。
3. 为 client 添加 Group Membership Protocol Mapper：
   - Token Claim Name：`groups`
   - Full group path：关闭（`full.path=false`）
   - Add to ID token：开启（应用实际从已验签 ID Token 读取 `groups`）
   - Access token / UserInfo：可按组织既有规范开启；不是本应用当前校验的唯一来源
4. 不把 `CN_AME_SSO_PermLedger` 映射为本地角色；应用角色由 `CN_AME` 本地 RBAC 决定。

## 5. 建立 confidential client

在 `Clients` 创建 client：

| Keycloak 字段 | 值 |
|---|---|
| Client ID | `ie-platform` |
| Name | `IE Motion Analysis System` |
| Client authentication | On（confidential client） |
| Standard flow | On |
| Implicit flow | Off |
| Direct access grants | Off |
| Service accounts | Off |
| Authorization services | Off |
| PKCE | `S256` |
| Valid redirect URIs | `https://iame.ap.inalfa.local:8092/api/auth/oidc/callback`（精确匹配，无通配符） |
| Web origins | `https://iame.ap.inalfa.local:8092`（不要附路径） |
| Root URL / Home URL | `https://iame.ap.inalfa.local:8092` |
| Front-channel logout | Off |
| Valid post logout redirect URIs | 留空 |
| Client access token lifespan | 继承 realm 默认值 |
| Scopes | `openid profile email` |

应用登出目前只吊销本地 refresh token，不调用 Keycloak `end_session_endpoint`；因此不要打开 Front-channel Logout，也不要配置一个应用尚未实现的登出 URI。不要把本机 `127.0.0.1` 回调登记为正式 URI。

### Client secret

- 从 Keycloak client 的 Credentials 页面获取 confidential client secret。
- 只注入到被忽略的 `app/api/.env` 或受 ACL 保护的 Windows 服务运行环境；不要写入此文档、`.env.example`、代码、日志或聊天。
- 如采用 DPAPI XML，必须由服务启动器在 Node 进程启动前以服务账号解密并注入 `AUTH_OIDC_CLIENT_SECRET`；应用本身不会读取/解密该 XML。
- 不要在终端输出、截图或 PowerShell 历史中暴露 secret。轮换时按维护窗口更新服务配置并重启。

## 6. 生产 `.env` 配置清单

以下是此 Keycloak + IIS/ARR 部署需要核对的完整环境变量块。合并到服务器现有的 `app/api/.env`，不要用此片段覆盖其余 AI、视频、SMTP 和运维调优配置。版本库中的 [`app/api/.env.example`](../../app/api/.env.example) 已同步入口和 OIDC 示例值。

```dotenv
# 服务：IIS HTTPS 8092 -> Node 回环 HTTP 3001
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
ORIGIN=https://iame.ap.inalfa.local:8092
WEB_BASE_URL=https://iame.ap.inalfa.local:8092

# 生产数据库：只允许 CLAUDE.md 指定目标和 41 张白名单表
DB_TYPE=mssql
DB_HOST=IRSCNYTFINEREPORT.ap.inalfa.local
DB_PORT=1433
DB_NAME=CN_AME
DB_USER=publicUser
DB_PASS=
DB_ENCRYPT=false
DB_POOL_MAX=30

# JWT：在目标服务器生成并仅写入被忽略的 app/api/.env / 受保护服务环境
JWT_ACCESS_SECRET=
JWT_REFRESH_SECRET=
JWT_ACCESS_TTL=15m
JWT_REFRESH_TTL=7d
JWT_MEDIA_TTL=4h

# OIDC：当前先保持关闭；Keycloak 与 IIS 验收通过、取得启用授权后再改为 true
AUTH_OIDC_ENABLED=false
AUTH_LOCAL_LOGIN_ENABLED=true
AUTH_REGISTRATION_ENABLED=false
AUTH_OIDC_ISSUER=https://sso.ap.inalfa.local/realms/inalfa
AUTH_OIDC_CLIENT_ID=ie-platform
AUTH_OIDC_CLIENT_SECRET=
AUTH_OIDC_REDIRECT_URI=https://iame.ap.inalfa.local:8092/api/auth/oidc/callback
AUTH_OIDC_REQUIRED_GROUP=app-ie
AUTH_OIDC_SYSTEM_CODE=ie
AUTH_OIDC_AUTO_PROVISION=true
AUTH_OIDC_DEFAULT_ROLE=viewer
AUTH_OIDC_FRONTEND_CALLBACK="#/oidc/callback"
AUTH_OIDC_TIMEOUT_MS=5000

# IIS/ARR 客户端 IP 信任链；ARR 必须覆写 x-real-ip
CLIENT_IP_HEADER=x-real-ip
TRUSTED_PROXIES=127.0.0.1,::1,::ffff:127.0.0.1
SEC_HSTS=on

# 生产运维密钥：部署时生成；不要留空后误以为指标已开放
METRICS_TOKEN=

# 基本日志和规则路径；如部署目录不同，按实际安装布局调整
LOG_LEVEL=info
LOG_DIR=./logs
RULES_DIR=../config/rules
```

### `.env` 重要说明

- `DB_PASS` 在仓库示例中留空；真实数据库口令只写进 gitignore 忽略的 `app/api/.env` 或部署密钥环境。生产数据库目标必须保持 `CN_AME@IRSCNYTFINEREPORT.ap.inalfa.local`、`publicUser`。
- `JWT_ACCESS_SECRET`、`JWT_REFRESH_SECRET`、`METRICS_TOKEN` 必须在服务器安全生成并填入受保护运行环境；不要把生成值回填到模板或文档。
- `AUTH_OIDC_ENABLED=false` 是准备阶段状态。启用时改为 `true` 并重启 API；建议首轮保留 `AUTH_LOCAL_LOGIN_ENABLED=true` 作为回退入口。
- `AUTH_OIDC_AUTO_PROVISION=true` 沿用现有 D2 决策：首次登录可能新增 `CN_AME.t_user` 与 `t_user_role` 记录并赋予 `viewer`。若不批准自动建档，先将其设为 `false` 并确保用户已在本地建档；不得在未授权时开启可能产生的生产写入。
- 若决定采用指南命名 `iep-prod` / `app-iep`，相应改成 `AUTH_OIDC_CLIENT_ID=iep-prod` 与 `AUTH_OIDC_REQUIRED_GROUP=app-iep`，Keycloak 两侧必须完全一致。
- 上面配置块不含数据库口令、JWT secret 或 OIDC client secret；此示例不能直接无修改地启动生产服务。

## 7. 顺序与验证

1. 先在目标主机确认 8092 空闲、DNS 与 HTTPS 证书有效；完成 IIS/ARR 到回环 API 的反代。
2. 配置 Keycloak client、组和 mapper，回读确认 redirect URI 与 Web Origin 无拼写/协议/端口差异。
3. 配置 `.env` 的 issuer、client ID、secret、固定回调与准入组；保持 `AUTH_OIDC_ENABLED=false`。
4. 运行隔离 OIDC 回归（不连生产 SQL Server）：

   ```powershell
   npm --prefix app/api run test:sso:isolated
   npm run ops:startup-check
   npm run ops:db-scope-check
   ```

5. 现场确认 Keycloak discovery 的 `issuer` 与配置完全一致；使用获准测试账号在组内登录，再用组外账号验证拒绝信息；核实 `preferred_username` 能命中只读 `CN_AME_SSO_User.login_name`，UserMap 的 `system_code` 为 `ie`。
6. 用户另行书面授权后才将 `AUTH_OIDC_ENABLED=true` 并重启；保持本地登录开启直到业务验收决定是否关闭。不要执行生产冒烟或数据库迁移，除非另有授权。
7. 验收后在配置台账登记 client/group/redirect/mapper、secret 文件名（不记 secret 值）、配置变更人和时间；保存 Keycloak realm 配置备份到既有受控位置。

### 回滚

将 `AUTH_OIDC_ENABLED=false`，保留 `AUTH_LOCAL_LOGIN_ENABLED=true` 并重启 API，即恢复本地登录入口。回滚不会自动删除已经创建的本地 SSO 用户；不得擅自删除用户数据。
