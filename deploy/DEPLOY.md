# 部署 `life-dashboard` 到 `home.gtworkout.top`

> **全程零 npm 依赖**，仅依赖 Node.js 18+ 内置标准库，常驻内存约 `25～45 MB`。对现有健身 (`gtworkout.top`)、随手记 (`money.gtworkout.top`)、念记 (`todo.gtworkout.top`) **100% 零侵入只读**。

## 1. 添加域名 DNS 解析
在 `gtworkout.top` 的域名解析控制台新增一条 `A` 记录：
- 主机记录：`home`
- 记录类型：`A`
- 记录值：`你的云服务器公网 IP`

## 2. 服务器部署与启动（已完成自动预置）
```bash
cd /var/www
git clone https://github.com/CGz4526/life-dashboard.git
cd life-dashboard
cp .env.example .env
# 编辑 .env 设置 APP_PASSWORD 与 AI_API_KEY

cp deploy/life-dashboard.service /etc/systemd/system/life-dashboard.service
systemctl daemon-reload
systemctl enable --now life-dashboard
systemctl status life-dashboard
```

## 3. 配置 Nginx 与签发 HTTPS 证书
```bash
cp deploy/nginx-home.gtworkout.top.conf /etc/nginx/sites-available/home.gtworkout.top
ln -sf /etc/nginx/sites-available/home.gtworkout.top /etc/nginx/sites-enabled/home.gtworkout.top
nginx -t && systemctl reload nginx

# 待 home.gtworkout.top DNS 生效后执行一行命令开启 HTTPS：
certbot --nginx -d home.gtworkout.top --non-interactive --agree-tos --redirect -m admin@gtworkout.top
```

## 4. 日常更新（双机开发同步上线）
在任意开发电脑提交推送至 GitHub 后，SSH 到云服务器执行：
```bash
cd /var/www/life-dashboard
git pull
systemctl restart life-dashboard
```
复盘存档与 WebPush 订阅保存在 `data/` 目录（已在 `.gitignore` 忽略），拉取更新不会覆盖任何线上状态。
