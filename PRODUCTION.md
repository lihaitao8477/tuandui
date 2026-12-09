# 生产运行手册 · V1.0.0

## 当前生产入口

- 业务员端：https://haotian-medical-ordering-production.up.railway.app/salesman/
- 管理员 PC 端：https://haotian-medical-ordering-production.up.railway.app/admin-pc/
- 管理员手机端：https://haotian-medical-ordering-production.up.railway.app/admin-mobile/
- 安卓下载：https://haotian-medical-ordering-production.up.railway.app/download.html
- 就绪检查：https://haotian-medical-ordering-production.up.railway.app/api/ready

## V1.0.0 发布门禁

发布前必须同时满足：

1. `npm ci` 成功，Node.js 使用 22 LTS。
2. `npm test` 通过。
3. `npm run build` 通过。
4. `ui-navigation.mjs`、`ui-salesman-registration.mjs`、`e2e-registration-approval.mjs`、`ui-order-no-payment.mjs`、`ui-visit-task.mjs` 全部通过。
5. APK 的 `versionName=1.0.0`、`versionCode=7`，且 `debuggable=false`、`allowBackup=false`、`usesCleartextTraffic=false`。
6. 生产环境 `ADMIN_PASSWORD` 至少 12 位，禁止使用默认口令。
7. `/api/ready` 返回 200，数据库和上传目录检查均为 `ok`。
8. 已生成并校验一份包含数据库、产品图片、资质文件和拜访照片的备份。

## 必需的 Railway 配置

| 变量 | 生产要求 |
|---|---|
| `NODE_ENV` | `production` |
| `ADMIN_PASSWORD` | 至少 12 位随机强口令，只由负责人保管 |
| `COOKIE_SECURE` | `1` |
| `APP_VERSION` | `1.0.0` |
| `SEED_DATA` | `0` |
| `PASSWORD_MIN_LENGTH` | `10` |
| `DATA_DIR` | `/data` |
| `DB_FILE` | `/data/medical.sqlite` |
| `BACKUP_DIR` | `/data/backups` |
| `IMAGES_DB` | `/data/images.json` |
| `UPLOAD_DIR` | `/data/uploads` |
| `LICENSE_FILE_DIR` | `/data/license-files` |
| `TASK_FILE_DIR` | `/data/task-files` |
| `MAX_BACKUPS` | `28` |
| `BACKUP_INTERVAL_HOURS` | `6` |

`ADMIN_PASSWORD_FORCE_ROTATE=1` 只用于确认要轮换主管理员的服务器初始密码。轮换成功并核验后应删除该变量，之后在主管理员端自行修改密码。

## 正式上线前清空演示数据

管理员登录后可先预演：

```json
POST /api/admin/clean-demo-data
{"mode":"dry-run","scope":"all-business"}
```

确认预演数量后执行全量业务初始化：

```json
POST /api/admin/clean-demo-data
{
  "mode":"apply",
  "scope":"all-business",
  "confirmation":"RESET_ALL_DEMO_BUSINESS_V1_0_0"
}
```

该操作会先自动生成 `backup-pre-launch-reset-*` 完整备份，再清空全部演示业务数据和上传文件，只保留管理员、角色权限、行政区目录及必要的系统元数据。该操作只能由超级管理员执行。

## 安全基线

- 所有会话使用 HttpOnly、Secure、SameSite=Lax Cookie。
- 改密、停用、角色变化会立即使旧会话失效。
- 未登录接口不返回药品、人员、客户、订单或资质数据。
- 写请求校验 Origin；不接受任意跨站来源。
- 响应包含 HSTS、CSP、X-Frame-Options、Referrer-Policy、Permissions-Policy 和 nosniff。
- 资质文件和拜访照片必须登录且通过所有权/角色检查后才能读取，并写入审计日志。
- 客户账户不提供登录入口，只由业务员选择并操作。

## 备份与恢复

系统每 6 小时创建完整备份包，保留 28 份。每份包含：

- `medical.sqlite`
- `images.json`
- `uploads/`
- `license-files/`
- `task-files/`
- `manifest.json`，包含每个文件的 SHA-256。

恢复必须在服务停止时执行：

```powershell
node deploy/restore-backup.js /data/backups/backup-scheduled-YYYY-MM-DD... --confirm
```

恢复脚本会先校验数据库 `quick_check` 和所有文件摘要，再把当前数据移动到 `_pre-restore-时间戳`，最后恢复备份。

注意：Railway 卷内备份只能防误删和逻辑损坏，不能防卷丢失。生产上线还必须在获得外部对象存储账号后，把最新备份同步到与 Railway 不同的存储区域，并做至少每季度一次的恢复演练。

## 监控与告警

- Railway 健康检查使用 `/api/ready`，数据库或上传目录不可写时返回 503。
- `.github/workflows/production-smoke.yml` 每 15 分钟检查一次就绪状态和安全头。
- 必须另外配置告警接收人；GitHub Actions 失败通知不能替代正式值班告警。

## 仍需外部资源完成的上线项

以下事项不能仅靠代码完成：

1. Railway 当前部署元数据仍是 `trial` 计划，需负责人升级到付费计划并选择合适的区域。
2. 需要外部对象存储/S3 兼容备份目标，才能完成真正的异地备份。
3. 需要正式 uptime 监控、日志聚合和告警渠道（短信、企业微信、邮件或电话）。
4. 需要业务负责人确认个人敏感信息处理告知、证照保存期限、删除申请流程和经办人权限。

在这些事项完成前，系统在功能和安全代码层面达到 V1.0.0 发布标准，但不能对外宣称已经具备完整生产 SLA。
