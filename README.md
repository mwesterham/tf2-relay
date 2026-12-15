### Starting

- Build image and run in shell

```
npm run build && docker build -t backpack-tf-relay:local . && docker run -p 8080:8080 -e SOURCE_URL="ws://laputa.local:30331/forwarded" backpack-tf-relay:local
```

- In seperate terminal, connect to the port

```
npx wscat -c ws://0.0.0.0:8080/forwarded
```

- Check the prometheus metrics / Check health

```
curl http://localhost:8080/metrics
curl http://localhost:8080/healthz
curl http://localhost:8080/readyz
```

- `/healthz` is the **liveness** probe. It returns `200 ok` whenever the process and its event loop respond, even while the backpack.tf source is disconnected and reconnecting. Point the Kubernetes `livenessProbe` here.
- `/readyz` is the **readiness** probe. It returns `200 ok` when the source is connected and has sent a message in the last 180 s, otherwise `503 degraded`. Point the Kubernetes `readinessProbe` here.

A source websocket timeout or error is logged and reconnected with backoff (1 s up to 30 s); it never exits the process.

### Vending through docker hub

```
npm run build \
&& docker build -t backpack-tf-relay:local . \
&& docker tag backpack-tf-relay:local mwesterham/backpack-tf-relay:latest \
&& docker push mwesterham/backpack-tf-relay:latest
```