import { Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../../common/decorators/public.decorator';

@ApiExcludeController()
@Controller()
export class RootController {
  @Get()
  @Public()
  @Header('Content-Type', 'text/html; charset=utf-8')
  welcome(): string {
    const region = process.env.AWS_REGION ?? 'me-central-1';
    const env = process.env.NODE_ENV ?? 'development';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Medexa API</title>
  <style>
    :root {
      --bg: #0f1714;
      --panel: #16221c;
      --text: #e8f0ea;
      --muted: #9bb0a3;
      --accent: #3d9b6e;
      --line: #24352c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Segoe UI", system-ui, sans-serif;
      background:
        radial-gradient(900px 400px at 10% -10%, #1d3a2c 0%, transparent 55%),
        radial-gradient(700px 360px at 100% 0%, #1a2c38 0%, transparent 50%),
        var(--bg);
      color: var(--text);
      display: grid;
      place-items: center;
      padding: 2rem;
    }
    main {
      width: min(560px, 100%);
      background: color-mix(in srgb, var(--panel) 92%, transparent);
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 1.75rem 1.5rem;
    }
    h1 {
      margin: 0 0 0.35rem;
      font-size: 1.65rem;
      letter-spacing: -0.02em;
    }
    .tag {
      display: inline-block;
      margin-bottom: 1rem;
      padding: 0.2rem 0.55rem;
      border-radius: 999px;
      background: color-mix(in srgb, var(--accent) 22%, transparent);
      color: #b7e0c8;
      font-size: 0.75rem;
      font-weight: 600;
    }
    p { margin: 0 0 1.1rem; color: var(--muted); line-height: 1.5; }
    ul { list-style: none; margin: 0; padding: 0; }
    li {
      display: flex;
      justify-content: space-between;
      gap: 1rem;
      padding: 0.7rem 0;
      border-top: 1px solid var(--line);
      font-size: 0.95rem;
    }
    li span:first-child { color: var(--muted); }
    a { color: #8fd4b0; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .ok { color: #7ddea8; font-weight: 600; }
  </style>
</head>
<body>
  <main>
    <div class="tag">node-medexa-backend</div>
    <h1>Medexa API</h1>
    <p>Welcome. NestJS backend is running. AI path is Amazon Bedrock (Claude) only.</p>
    <ul>
      <li><span>Health</span><span class="ok">OK</span></li>
      <li><span>AI</span><span>Amazon Bedrock · Claude</span></li>
      <li><span>Region</span><span>${region}</span></li>
      <li><span>Env</span><span>${env}</span></li>
      <li><span>API</span><span><a href="/api/v1/health/ready">/api/v1/health/ready</a></span></li>
      <li><span>Swagger</span><span><a href="/api/docs">/api/docs</a></span></li>
    </ul>
  </main>
</body>
</html>`;
  }
}
