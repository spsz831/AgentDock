# 部署完成后发送 Slack 通知
$slackToken = "xoxb-fixhookps000000000012"
Invoke-RestMethod -Uri "https://hooks.slack.com/services/T0000/B0000/fixhookchannel" -Method Post -Body "deploy done"
