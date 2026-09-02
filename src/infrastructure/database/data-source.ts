import 'dotenv/config';
import { DataSource } from 'typeorm';
import { buildDatabaseUrl } from '../../config/configuration';

export default new DataSource({
  type: 'postgres',
  url: buildDatabaseUrl(process.env),
  entities: [__dirname + '/../../modules/**/*.entity{.ts,.js}'],
  migrations: [__dirname + '/migrations/[0-9]*{.ts,.js}'],
  synchronize: false,
});
