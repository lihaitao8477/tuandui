# Railway 部署

## 入口

- 业务员端：`/salesman/index.html`
- PC 管理端：`/admin-pc/index.html`
- 手机管理端：`/admin-mobile/index.html`
- 健康检查：`/check.html`
- 安卓安装包：`/download.html`

Railway 使用根目录 `Dockerfile` 构建，启动命令为 `node deploy/server.js`。

## 持久化

在 Railway 为服务挂载 Volume，并设置：

| 环境变量 | 建议值 |
|---|---|
| `DATA_DIR` | `/data` |
| `DB_FILE` | `/data/medical.sqlite` |
| `BACKUP_DIR` | `/data/backups` |
| `IMAGES_DB` | `/data/images.json` |
| `UPLOAD_DIR` | `/data/uploads` |

还需要在 Railway Variables 中配置 `ADMIN_PASSWORD`。支付网关相关密钥按实际需要配置。

## 部署

Railway 连接仓库后会自动按 Dockerfile 构建。命令行部署可执行：

```powershell
railway up --service haotian-medical-ordering --detach -y
railway service status --service haotian-medical-ordering --json
```

修改前端源码后，本地先生成部署页面：

```powershell
npm run build
```

部署文件中不包含服务器配置文件、部署脚本、测试文件、原生安装包工程或本机数据库。
