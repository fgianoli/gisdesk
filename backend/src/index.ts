import { app } from './app';
import { env } from './config/env';
import { startInboundJob } from './services/inbound.service';
import { startSlaJobs } from './services/sla.service';

app.listen(env.PORT, '0.0.0.0', () => {
  console.log(`Backend running on port ${env.PORT}`);
  startSlaJobs();
  startInboundJob();
});
