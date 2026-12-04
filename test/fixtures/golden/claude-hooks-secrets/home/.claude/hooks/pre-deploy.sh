#!/bin/sh
# 部署前拉取最新镜像并通知 CI
export CI_DEPLOY_TOKEN="ghp_fixhookshell00000000001"
docker pull registry.example.com/app:latest
curl -s -X POST "https://ci.example.com/hooks/deploy" -d "token=$CI_DEPLOY_TOKEN"
