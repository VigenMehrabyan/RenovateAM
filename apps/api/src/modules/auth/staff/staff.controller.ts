import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '@common/decorators/current-user.decorator';
import { RequirePermissions } from '@common/decorators/require-permissions.decorator';
import { toActor, type AuthUser } from '@common/types/auth-user';
import { ChangeRoleDto } from './dto/change-role.dto';
import { CreateStaffDto } from './dto/create-staff.dto';
import { UpdateStaffDto } from './dto/update-staff.dto';
import { StaffService } from './staff.service';
import type { StaffDetailResponse, StaffListResponse, StaffMember } from './staff.types';

/**
 * Раздел «Сотрудники» (docs/requirements/2026-12-admin-users-plan.md, §3.3).
 *
 * Контроллер живёт в модуле auth, хотя адрес начинается на `/admin`: таблицей
 * users владеет auth (прецедент: лиды чата в модуле chat под `/admin/chat`).
 *
 * Каждый эндпоинт закрыт правом раздела: на классе вход в админку, на методе
 * действие. Права `staff.*` есть только у SUPER_ADMIN (решение заказчика 7а.1).
 * Ни один ответ не содержит пароля или его хеша (К-Б.3).
 */
@RequirePermissions('admin.access')
@Controller('admin/staff')
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @RequirePermissions('staff.read')
  @Get()
  async list(@CurrentUser() user: AuthUser): Promise<StaffListResponse> {
    return this.staff.list(toActor(user));
  }

  /** Карточка по прямой ссылке: удалённый, клиент, несуществующий 404. */
  @RequirePermissions('staff.read')
  @Get(':id')
  async detail(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<StaffDetailResponse> {
    return this.staff.detail(id, toActor(user));
  }

  /** Лимит 10 в минуту на IP, как у входа и регистрации (К-А.15). */
  @RequirePermissions('staff.create')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  @HttpCode(201)
  async create(
    @Body() dto: CreateStaffDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{ staff: StaffMember; passwordEmailSent: boolean }> {
    return this.staff.create(dto, toActor(user));
  }

  @RequirePermissions('staff.update')
  @Patch(':id')
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStaffDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{ staff: StaffMember }> {
    return this.staff.update(id, dto, toActor(user));
  }

  @RequirePermissions('staff.role.change')
  @Patch(':id/role')
  async changeRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeRoleDto,
    @CurrentUser() user: AuthUser,
  ): Promise<{ staff: StaffMember; changed: boolean }> {
    return this.staff.changeRole(id, dto.role, toActor(user));
  }

  /** Новый временный пароль письмом. Лимит 10 в минуту на IP (К-А.15). */
  @RequirePermissions('staff.password.reset')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post(':id/temporary-password')
  @HttpCode(200)
  async resetPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<{ staff: StaffMember; passwordEmailSent: boolean }> {
    return this.staff.resetPassword(id, toActor(user));
  }

  @RequirePermissions('staff.delete')
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
  ): Promise<void> {
    await this.staff.remove(id, toActor(user));
  }
}
