import { spawn } from 'node:child_process'
import type { Plugin } from 'vite'

// Optional dev-only transport for Windows hosts without WSL localhost forwarding.
// Accept only the experiment routes. No shell, user-controlled URLs or worker routes.
export function wslTransport(distro: string, port: number): Plugin {
  return {
    name: 'uplinklab-wsl',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.slice(4)
        if (!req.url?.startsWith('/api/') || !path) return next()
        const method = req.method ?? ''
        const key = req.headers['idempotency-key']
        if (
          !/^\/experiments(?:\/[0-9a-f-]{36}(?:\/results)?)?$/.test(path) ||
          !['POST', 'GET', 'DELETE'].includes(method) ||
          (method === 'POST' && (typeof key !== 'string' || !/^[0-9a-f-]{36}$/.test(key)))
        ) {
          res.writeHead(400).end()
          return
        }
        const args = [
          '-d',
          distro,
          '--exec',
          'curl',
          '-q',
          '-sS',
          '--max-time',
          '15',
          '-w',
          '%{response_code}',
          '-X',
          method,
          'http://127.0.0.1:' + port + path,
        ]
        if (method === 'POST')
          args.push(
            '-H',
            'Content-Type: application/yaml',
            '-H',
            'Idempotency-Key: ' + key,
            '--data-binary',
            '@-',
          )
        const child = spawn('wsl.exe', args, { windowsHide: true })
        let data = ''
        child.stdout.setEncoding('utf8').on('data', (chunk) => {
          data += chunk
        })
        child.stdin.on('error', () => {})
        req.pipe(child.stdin)
        child.on('error', () => res.writeHead(502).end('Could not start WSL'))
        child.on('close', (code) => {
          if (res.writableEnded) return
          const status = Number(data.slice(-3))
          if (code || !(status >= 100 && status <= 599))
            res.writeHead(502).end('WSL service unavailable')
          else res.writeHead(status, { 'Content-Type': 'application/json' }).end(data.slice(0, -3))
        })
      })
    },
  }
}
