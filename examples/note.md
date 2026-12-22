---
title: 在最后几行里找端口错误
type: note
summary: ''
tags: [终端, 排查]
category: 工具箱
createdAt: '2026-01-10'
updatedAt: '2026-01-10'
---

调试本地服务时，先在最近的日志里搜端口占用。不确定是谁占用了它，再看完整堆栈。

```bash
$ tail -n 120 service.log | grep -n 'EADDRINUSE' # 只查最近记录
```

```stack
Error: listen EADDRINUSE: address already in use 127.0.0.1:4173
    at Server.listen (node:net:2091:7)
```

- [ ] 记下占用的端口
- [ ] 处理旧进程后重试
