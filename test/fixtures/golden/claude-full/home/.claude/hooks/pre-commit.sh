#!/bin/sh
# 提交前跑一遍 lint
npx eslint --quiet . || exit 1
