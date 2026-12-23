import { randomBytes } from 'crypto';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

const OLD_DEFAULT_PASSWORD = 'admin123';

async function main() {
  const admins = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: { email: true, password: true, active: true },
  });

  // L'admin iniziale si crea solo su un'installazione vuota, con una password casuale
  if (admins.length === 0) {
    const email = 'admin@ticketing.local';
    const password = randomBytes(12).toString('base64url');
    await prisma.user.create({
      data: { email, name: 'Administrator', password: await bcrypt.hash(password, 10), role: 'ADMIN' },
    });
    console.log(`Creato l'admin iniziale: ${email} / ${password}  (cambia la password al primo accesso)`);
    return;
  }

  for (const admin of admins) {
    if (admin.active && (await bcrypt.compare(OLD_DEFAULT_PASSWORD, admin.password))) {
      console.warn(`ATTENZIONE: ${admin.email} usa ancora la vecchia password predefinita. Cambiala subito.`);
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
