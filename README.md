# codex-switch

`codex-switch` 用于保存和恢复 Codex ChatGPT 身份验证状态的命名快照。
它基于位于 `~/.codex/auth.json` 的本地备用身份验证文件构建。默认会在这个工具所在项目目录下创建一个 `.codex-profiles/` 目录，用来存放保存下来的快照；这个目录应加入 Git 忽略列表，不要提交。

## 运行方式

如果你还没有把这个工具安装为全局命令，就在仓库目录里直接运行：

```bash
node bin/codex-switch.js add plus
node bin/codex-switch.js list
node bin/codex-switch.js current
node bin/codex-switch.js use plus
```

这里的 `bin/codex-switch.js` 是这个项目的命令行入口文件，[package.json](/mnt/e/repository/aiagent/codex-switch/package.json) 里已经把它声明成了 `codex-switch` 这个命令。

如果你之后想直接输入 `codex-switch`，可以在项目目录里执行：

```bash
npm link
```

执行后就可以这样使用：

```bash
codex-switch add plus
codex-switch list
codex-switch current
codex-switch use plus
codex-switch delete plus
```

## 首次初始化

如果你已经执行过 `npm link`，推荐再执行一次下面这条命令，把 Bash 补全初始化写入 `~/.bashrc`：

```bash
codex-switch init bash
```

执行完成后，打开一个新的 Bash shell，或者手动执行：

```bash
source ~/.bashrc
```

## 命令

```bash
codex-switch add <name>
codex-switch list
codex-switch delete <name>
codex-switch use <name>
codex-switch current
codex-switch completion bash
codex-switch init bash
```

如果你还没有执行 `npm link`，把上面的 `codex-switch` 替换成 `node bin/codex-switch.js` 即可。

## Bash 补全

当前只提供 Bash 补全。
在 Bash 环境里执行下面这条命令后，`codex-switch use <Tab>` 和 `codex-switch delete <Tab>` 可以补全已保存的 profile 名：

```bash
source <(codex-switch completion bash)
```

如果想让补全在之后的新 Bash shell 里也自动生效，推荐直接运行 `codex-switch init bash`。
这适用于 Linux 或 WSL 中的 Bash；当前不提供 Windows `cmd` 或 PowerShell 的补全脚本。

## 存储

- `./.codex-profiles/profiles/<name>/auth.json`
- `./.codex-profiles/profiles/<name>/meta.json`
- `./.codex-profiles/backups/<timestamp>.auth.json`
- `./.codex-profiles/state.json`

## 典型流程

1. 使用要捕获的帐户状态登录 Codex。
2. 运行 `codex-switch add plus` 或其他名称。
3. 切换到其他席位或套餐后，重复上述步骤，例如 `codex-switch add business`。
4. 不再需要某个快照时，使用 `codex-switch delete business` 删除本地保存的 profile。
5. 切换回原席位或套餐时，使用 `codex-switch use plus` 或 `codex-switch use business`。

使用后，请打开一个新的 Codex 会话，以便正确加载新的身份验证快照。

## 注意事项

- 此工具不会调用网络。
- 它不会尝试修改 `config.toml` 中的隐藏工作区设置。
- 它不会打印原始令牌，但保存的 `auth.json` 快照包含敏感信息，应像对待凭据一样谨慎处理。
- 当前实际生效的 Codex 登录文件仍然是 `~/.codex/auth.json`，仓库内保存的是切换用的快照副本。
- 可以使用 `CODEX_HOME` 和 `CODEX_SWITCH_HOME` 来覆盖默认存储位置。
