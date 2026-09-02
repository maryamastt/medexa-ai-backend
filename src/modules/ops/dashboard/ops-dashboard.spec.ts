import { describe, expect, it, jest } from '@jest/globals';
import { runInNewContext } from 'node:vm';
import { OPS_DASHBOARD_HTML } from './ops-dashboard';

type MockedMethod = ReturnType<typeof jest.fn>;

class FakeNode {
  children: FakeNode[] = [];
  className = '';
  disabled = false;
  firstChild: FakeNode | null = null;
  listeners: Record<string, () => void> = {};
  style: Record<string, string> = {};
  textContent = '';

  appendChild(child: FakeNode) {
    this.children.push(child);
    this.firstChild = this.children[0] ?? null;
    return child;
  }

  removeChild(child: FakeNode) {
    this.children = this.children.filter((candidate) => candidate !== child);
    this.firstChild = this.children[0] ?? null;
  }

  addEventListener(event: string, listener: () => void) {
    this.listeners[event] = listener;
  }

  querySelectorAll() {
    return [];
  }
}

type DashboardHarness = {
  fetchMock: MockedMethod;
  elements: Record<string, FakeNode & { value?: string }>;
  testApi: {
    loadEnvironment: () => void;
    loadLive: () => void;
    loadList: (key: string, reset?: boolean) => void;
    pager: (key: string, generatedAt: string) => void;
    safeActivityDetail: (
      kind: string,
      item: Record<string, unknown>,
    ) => Record<string, unknown>;
    states: Record<
      string,
      {
        cursor: string | null;
        history: Array<string | null>;
        loading: boolean;
        next: string | null;
        page: number;
      }
    >;
  };
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((fulfill) => {
    resolve = fulfill;
  });
  return { promise, resolve };
}

function createDashboardHarness(): DashboardHarness {
  const elements: DashboardHarness['elements'] = {};
  for (const key of ['api', 'agents', 'users', 'logins']) {
    elements[`${key}-content`] = new FakeNode();
    elements[`${key}-pager`] = new FakeNode();
    elements[`${key}-window`] = Object.assign(new FakeNode(), { value: '120' });
    elements[`${key}-limit`] = Object.assign(new FakeNode(), { value: '50' });
    elements[`${key}-search`] = Object.assign(new FakeNode(), { value: '' });
    elements[`${key}-status`] = Object.assign(new FakeNode(), { value: '' });
  }
  for (const id of [
    'environment-content',
    'environment-updated',
    'live-cards',
    'live-errors',
    'live-runtime',
    'live-state',
    'live-updated',
  ]) {
    elements[id] = new FakeNode();
  }
  elements['live-window'] = Object.assign(new FakeNode(), { value: '120' });
  elements['api-rate'] = Object.assign(new FakeNode(), { value: '10000' });
  elements['ops-logout'] = new FakeNode();
  elements['connection-state'] = new FakeNode();

  const fetchMock = jest.fn();
  const script = OPS_DASHBOARD_HTML.match(
    /<script>([\s\S]*?)<\/script>/,
  )?.[1];
  if (!script) throw new Error('Dashboard script was not found');
  const testHook = `
    globalThis.__dashboardTest = {
      loadEnvironment: loadEnvironment,
      loadLive: loadLive,
      loadList: loadList,
      pager: pager,
      safeActivityDetail: safeActivityDetail,
      states: states
    };
    return;
  `;
  const testScript = script.replace(
    "    document.querySelectorAll('[data-view]').forEach(function(button){button.addEventListener",
    `${testHook}    document.querySelectorAll('[data-view]').forEach(function(button){button.addEventListener`,
  );
  const context = {
    AbortController,
    Node: FakeNode,
    URLSearchParams,
    console,
    document: {
      createElement: () => new FakeNode(),
      createTextNode: (value: unknown) =>
        Object.assign(new FakeNode(), { textContent: String(value) }),
      getElementById: (id: string) => elements[id],
    },
    fetch: fetchMock,
  };
  runInNewContext(testScript, context);

  return {
    elements,
    fetchMock,
    testApi: (
      context as typeof context & {
        __dashboardTest: DashboardHarness['testApi'];
      }
    ).__dashboardTest,
  };
}

async function flushPromises() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('operations dashboard shell', () => {
  it.each([
    ['live-monitoring', 'Live Monitoring'],
    ['api-general-logs', 'API General Logs'],
    ['my-agents', 'My Agents'],
    ['user-activity', 'User Activity'],
    ['login-activity', 'Login Activity'],
    ['environment-details', 'Environment Details'],
  ])('contains the %s sidebar view', (id, label) => {
    expect(OPS_DASHBOARD_HTML).toContain(`data-view="${id}"`);
    expect(OPS_DASHBOARD_HTML).toContain(`id="view-${id}"`);
    expect(OPS_DASHBOARD_HTML).toContain(label);
  });

  it.each([
    '/api/v1/ops/live',
    '/api/v1/ops/api-logs',
    '/api/v1/ops/agents',
    '/api/v1/ops/user-activity',
    '/api/v1/ops/login-activity',
    '/api/v1/ops/environment',
  ])('fetches the protected same-origin endpoint %s', (endpoint) => {
    expect(OPS_DASHBOARD_HTML).toContain(`'${endpoint}'`);
  });

  it('provides the three safe log-detail tabs', () => {
    expect(OPS_DASHBOARD_HTML).toContain('data-detail-tab="full"');
    expect(OPS_DASHBOARD_HTML).toContain('data-detail-tab="request"');
    expect(OPS_DASHBOARD_HTML).toContain('data-detail-tab="response"');
    expect(OPS_DASHBOARD_HTML).toContain('Full log');
    expect(OPS_DASHBOARD_HTML).toContain('Request');
    expect(OPS_DASHBOARD_HTML).toContain('Response');
  });

  it('marks live as 5 seconds, API logs as configurable with a 10 second default, and other views as manual', () => {
    expect(OPS_DASHBOARD_HTML).toContain("refreshMs: 5000");
    expect(OPS_DASHBOARD_HTML).toContain("refreshMs: 10000");
    expect(OPS_DASHBOARD_HTML).toContain('data-refresh-policy="live-5000"');
    expect(OPS_DASHBOARD_HTML).toContain('data-refresh-policy="configurable-10000"');
    expect(OPS_DASHBOARD_HTML.match(/data-refresh-policy="manual"/g)).toHaveLength(4);
  });

  it('shows a near-live sanitized server error stream', () => {
    expect(OPS_DASHBOARD_HTML).toContain('id="live-errors"');
    expect(OPS_DASHBOARD_HTML).toContain('minStatus=500&limit=25');
    expect(OPS_DASHBOARD_HTML).toContain('Sanitized HTTP 5xx events');
  });

  it('includes logout control and long date-range windows', () => {
    expect(OPS_DASHBOARD_HTML).toContain('id="ops-logout"');
    expect(OPS_DASHBOARD_HTML).toContain('>2 hours</option>');
    expect(OPS_DASHBOARD_HTML).toContain('value="2880">2 days</option>');
    expect(OPS_DASHBOARD_HTML).toContain('value="10080">7 days</option>');
    expect(OPS_DASHBOARD_HTML).toContain('value="20160">14 days</option>');
    expect(OPS_DASHBOARD_HTML).toContain('value="43200">30 days</option>');
    expect(OPS_DASHBOARD_HTML).toContain('value="129600">3 months</option>');
  });

  it('renders API values with DOM text nodes and never interpolates them into HTML', () => {
    expect(OPS_DASHBOARD_HTML).toContain('document.createTextNode');
    expect(OPS_DASHBOARD_HTML).toContain('.textContent =');
    expect(OPS_DASHBOARD_HTML).not.toContain('.innerHTML =');
    expect(OPS_DASHBOARD_HTML).not.toContain('insertAdjacentHTML');
  });

  it('aborts an older list request and ignores its late response and cursor', async () => {
    const harness = createDashboardHarness();
    const older = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const newer = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    harness.fetchMock
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    harness.testApi.loadList('api');
    const olderSignal = harness.fetchMock.mock.calls[0][1].signal as AbortSignal;
    harness.testApi.loadList('api', true);

    expect(olderSignal.aborted).toBe(true);
    newer.resolve({
      ok: true,
      json: async () => ({
        events: [],
        generatedAt: '2026-08-27T12:00:00.000Z',
        nextCursor: 'new-cursor',
      }),
    });
    await flushPromises();
    const pagerRenderedByNewerRequest =
      harness.elements['api-pager'].children[0];
    older.resolve({
      ok: true,
      json: async () => ({
        events: [],
        generatedAt: '2026-08-27T11:00:00.000Z',
        nextCursor: 'stale-cursor',
      }),
    });
    await flushPromises();

    expect(harness.testApi.states.api.next).toBe('new-cursor');
    expect(harness.elements['api-pager'].children[0]).toBe(
      pagerRenderedByNewerRequest,
    );
  });

  it('clears the pager while loading and blocks competing page requests', async () => {
    const harness = createDashboardHarness();
    harness.testApi.states.api.next = 'page-two';
    harness.testApi.pager('api', '2026-08-27T12:00:00.000Z');
    const nextButton =
      harness.elements['api-pager'].children[1].children[1];
    const pageRequest = deferred<{
      ok: boolean;
      json: () => Promise<unknown>;
    }>();
    harness.fetchMock.mockReturnValue(pageRequest.promise);

    nextButton.listeners.click();
    nextButton.listeners.click();

    expect(harness.fetchMock).toHaveBeenCalledTimes(1);
    expect(harness.testApi.states.api.page).toBe(2);
    expect(harness.testApi.states.api.loading).toBe(true);
    expect(harness.elements['api-pager'].children).toHaveLength(0);

    pageRequest.resolve({
      ok: true,
      json: async () => ({
        events: [],
        generatedAt: '2026-08-27T12:01:00.000Z',
        nextCursor: null,
      }),
    });
    await flushPromises();
    expect(harness.testApi.states.api.loading).toBe(false);
  });

  it('aborts older live metric and error requests and ignores late responses', async () => {
    const harness = createDashboardHarness();
    const olderMetrics =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const olderErrors =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const newerMetrics =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const newerErrors =
      deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    harness.fetchMock
      .mockReturnValueOnce(olderMetrics.promise)
      .mockReturnValueOnce(olderErrors.promise)
      .mockReturnValueOnce(newerMetrics.promise)
      .mockReturnValueOnce(newerErrors.promise);

    harness.testApi.loadLive();
    const olderSignals = harness.fetchMock.mock.calls.map(
      (call) => call[1].signal as AbortSignal,
    );
    harness.testApi.loadLive();

    expect(olderSignals).toHaveLength(2);
    expect(olderSignals.every((signal) => signal.aborted)).toBe(true);
    newerMetrics.resolve({
      ok: true,
      json: async () => ({
        generatedAt: '2026-08-27T12:00:00.000Z',
        metrics: { apiRequests: 222 },
      }),
    });
    newerErrors.resolve({
      ok: true,
      json: async () => ({ events: [] }),
    });
    await flushPromises();
    const cardsRenderedByNewerRequest =
      harness.elements['live-cards'].children[0];
    const errorsRenderedByNewerRequest =
      harness.elements['live-errors'].children[0];

    olderMetrics.resolve({
      ok: true,
      json: async () => ({
        generatedAt: '2026-08-27T11:00:00.000Z',
        metrics: { apiRequests: 111 },
      }),
    });
    olderErrors.resolve({
      ok: true,
      json: async () => ({ events: [{ route: '/stale' }] }),
    });
    await flushPromises();

    expect(harness.elements['live-cards'].children[0]).toBe(
      cardsRenderedByNewerRequest,
    );
    expect(harness.elements['live-errors'].children[0]).toBe(
      errorsRenderedByNewerRequest,
    );
  });

  it('aborts an older environment request and ignores its late response', async () => {
    const harness = createDashboardHarness();
    const older = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    const newer = deferred<{ ok: boolean; json: () => Promise<unknown> }>();
    harness.fetchMock
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    harness.testApi.loadEnvironment();
    const olderSignal = harness.fetchMock.mock.calls[0][1].signal as AbortSignal;
    harness.testApi.loadEnvironment();

    expect(olderSignal.aborted).toBe(true);
    newer.resolve({
      ok: true,
      json: async () => ({
        deploymentEnvironment: 'newer',
        generatedAt: '2026-08-27T12:00:00.000Z',
      }),
    });
    await flushPromises();
    const gridRenderedByNewerRequest =
      harness.elements['environment-content'].children[0];
    older.resolve({
      ok: true,
      json: async () => ({
        deploymentEnvironment: 'stale',
        generatedAt: '2026-08-27T11:00:00.000Z',
      }),
    });
    await flushPromises();

    expect(harness.elements['environment-content'].children[0]).toBe(
      gridRenderedByNewerRequest,
    );
  });

  it('allowlists only scalar type and value fields from nested references', () => {
    const { safeActivityDetail } = createDashboardHarness().testApi;
    const secret = { token: 'do-not-render' };

    expect(
      safeActivityDetail('agents', {
        reference: {
          type: 'claim',
          value: 'masked-123',
          nested: secret,
          metadata: { patientName: 'Sensitive' },
        },
      }).reference,
    ).toEqual({ type: 'claim', value: 'masked-123' });
    expect(
      safeActivityDetail('users', {
        resource: {
          type: { nested: secret },
          value: { nested: secret },
          metadata: secret,
        },
      }).resource,
    ).toEqual({});
  });

  it.each([
    'requestBody',
    'responseBody',
    'requestHeaders',
    'responseHeaders',
    'authorizationToken',
    'rawUserAgent',
    'rawIntegrationError',
    'databaseId',
    'patientName',
  ])('does not request or render forbidden field %s', (field) => {
    expect(OPS_DASHBOARD_HTML).not.toContain(field);
  });
});
