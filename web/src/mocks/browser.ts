import { http, HttpResponse } from 'msw';
import { setupWorker } from 'msw/browser';

// HDMI switches of the MiOS desktop view (state kept in memory for the mocked session)
const hdmiState = { recovery: false, passthrough: false };

export const handlers = [
  http.get('/api/vm/hdmi/recovery', () => {
    return HttpResponse.json({ code: 0, data: { enabled: hdmiState.recovery } });
  }),
  http.post('/api/vm/hdmi/recovery', async ({ request }) => {
    const body = (await request.json()) as { enabled?: boolean };
    hdmiState.recovery = !!body?.enabled;
    return HttpResponse.json({ code: 0, data: null });
  }),
  http.get('/api/vm/hdmi/passthrough', () => {
    return HttpResponse.json({ code: 0, data: { enabled: hdmiState.passthrough } });
  }),
  http.post('/api/vm/hdmi/passthrough', async ({ request }) => {
    const body = (await request.json()) as { enabled?: boolean };
    hdmiState.passthrough = !!body?.enabled;
    return HttpResponse.json({ code: 0, data: null });
  }),
  http.post('/api/auth/login', () => {
    return HttpResponse.json({
      code: 0,
      data: {
        token: 'mocked_token'
      }
    });
  })
];
export const worker = setupWorker(...handlers);
