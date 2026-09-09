import http from 'http';

function request(options: http.RequestOptions, postData?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    if (postData) {
      req.write(JSON.stringify(postData));
    }
    req.end();
  });
}

async function testAll() {
  console.log('--- TESTING DENIALS API ENDPOINTS ---');

  // 1. Status
  const statusRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials/status',
    method: 'GET',
  });
  console.log('1. GET /denials/status ->', statusRes.status, statusRes.body);

  // 2. List
  const listRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials',
    method: 'GET',
    headers: { 'x-tenant-id': '11111111-1111-4111-8111-111111111111' },
  });
  console.log('2. GET /denials (list) -> Status:', listRes.status, 'Count:', Array.isArray(listRes.body) ? listRes.body.length : listRes.body);

  // 3. HICAL List
  const hicalRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials/hical-reports',
    method: 'GET',
    headers: { 'x-tenant-id': '11111111-1111-4111-8111-111111111111' },
  });
  console.log('3. GET /denials/hical-reports -> Status:', hicalRes.status, 'Count:', Array.isArray(hicalRes.body) ? hicalRes.body.length : hicalRes.body);

  // 4. Get by ID
  const getRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials/10000000-0000-0000-0000-000000000001',
    method: 'GET',
    headers: { 'x-tenant-id': '11111111-1111-4111-8111-111111111111' },
  });
  console.log('4. GET /denials/:id -> Status:', getRes.status, 'ID:', getRes.body?.id || getRes.body);

  // 5. Draft Appeal
  const draftRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials/10000000-0000-0000-0000-000000000001/draft',
    method: 'POST',
    headers: { 'x-tenant-id': '11111111-1111-4111-8111-111111111111', 'Content-Type': 'application/json' },
  });
  console.log('5. POST /denials/:id/draft -> Status:', draftRes.status, 'Appeal ID:', draftRes.body?.id || draftRes.body);

  // 6. Submit Appeal
  const submitRes = await request({
    hostname: 'localhost',
    port: 3000,
    path: '/api/v1/denials/10000000-0000-0000-0000-000000000001/submit-appeal',
    method: 'POST',
    headers: {
      'x-tenant-id': '11111111-1111-4111-8111-111111111111',
      'x-actor-id': '33333333-3333-4333-8333-333333333333',
      'Content-Type': 'application/json',
    },
  });
  console.log('6. POST /denials/:id/submit-appeal -> Status:', submitRes.status, submitRes.body);

  // 7. Outcome Update (WON)
  const resolveRes = await request(
    {
      hostname: 'localhost',
      port: 3000,
      path: '/api/v1/denials/10000000-0000-0000-0000-000000000001/resolve',
      method: 'POST',
      headers: {
        'x-tenant-id': '11111111-1111-4111-8111-111111111111',
        'x-actor-id': '33333333-3333-4333-8333-333333333333',
        'Content-Type': 'application/json',
      },
    },
    { outcome: 'won' },
  );
  console.log('7. POST /denials/:id/resolve -> Status:', resolveRes.status, 'Denial Status:', resolveRes.body?.denial_status || resolveRes.body);
}

testAll().catch(console.error);
