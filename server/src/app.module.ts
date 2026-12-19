import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { ClienteModule } from './cliente/cliente.module';
import { EventoModule } from './evento/evento.module';
import { InscricaoModule } from './inscricao/inscricao.module';
import { PagamentoModule } from './pagamento/pagamento.module';
import { OrganizadorModule } from './organizador/organizador.module';
import { AdminAuthModule } from './admin-auth/admin-auth.module';
import { AdminModule } from './admin/admin.module';
import { StaffAuthModule } from './staff-auth/staff-auth.module';
import { StaffModule } from './staff/staff.module';
import { CronometragemModule } from './cronometragem/cronometragem.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { ArteModule } from './arte/arte.module';
import { DependenteModule } from './dependente/dependente.module';
import { ContatoModule } from './contato/contato.module';
import { CotacaoCronometragemModule } from './cotacao-cronometragem/cotacao-cronometragem.module';
import { ComboModule } from './combo/combo.module';
import { envValidationSchema } from './config/env.validation';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envValidationSchema,
    }),
    PrismaModule,
    AuthModule,
    ClienteModule,
    DependenteModule,
    EventoModule,
    InscricaoModule,
    PagamentoModule,
    OrganizadorModule,
    AdminAuthModule,
    AdminModule,
    StaffAuthModule,
    StaffModule,
    CronometragemModule,
    AuditLogModule,
    ArteModule,
    ContatoModule,
    CotacaoCronometragemModule,
    ComboModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
