#!/bin/sh
# 病历工作台（local-med-workbench 2.12.5）安装脚本
# 用法：sh 安装.sh
#
# 一套代码两个面：
#   - DSH（dsh web / CLI）：注册三个模型工具 med_patient / med_clinical / med_document
#   - dsh-go 手机 App：注册四个面板（病案、本对话素材库、共用模板库、设置）；病人库并入病案
# 引擎里有哪个服务就挂哪个面；两个都有就两个面都在。
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
PLUGIN="$DIR"
if [ ! -f "$PLUGIN/package.json" ]; then
  echo "请在解压后的 local-med-workbench 目录里运行这个脚本（找不到 package.json）" >&2
  exit 1
fi
if ! command -v dsh >/dev/null 2>&1; then
  echo "没找到 dsh 命令。请先装 DSH（npm i -g @deepseek-ai/dsh），或把这个文件夹直接拷到 dsh-go 的插件目录。" >&2
  exit 1
fi
echo "正在安装：$PLUGIN"
dsh plugin --profile web add "$PLUGIN"
echo
echo "装好了。"
echo "  · dsh web / CLI：重启后新开会话，让模型「用 med_patient 列出病人」即可。"
echo "  · dsh-go App：重启 App 后，输入框上方会出现「本对话」「模板」两个按钮，插件页里有「设置」。"
echo
echo "数据目录默认 ~/病历（可用环境变量 DSH_MED_ROOT 改）。"
