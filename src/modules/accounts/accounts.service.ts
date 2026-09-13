import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from './entities/role.entity';
import { Tenant } from './entities/tenant.entity';
import { User } from './entities/user.entity';
import { Permission } from './entities/permission.entity';
import { RolePermission } from './entities/role-permission.entity';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { getProductionFallbackTenantId } from '../../common/tenancy/tenant-context';

export type AuthenticatedAccount = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  tenant: { id: string; name: string; slug: string };
  role: { id?: string; name?: string };
  permissions: string[];
};

@Injectable()
export class AccountsService {
  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,

    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,

    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,

    @InjectRepository(RolePermission)
    private readonly rolePermissionRepository: Repository<RolePermission>,

    private readonly prisma: PrismaService,
  ) {}

  async createTenant(data: Partial<Tenant>) {
    const tenant = this.tenantRepository.create(data);
    return this.tenantRepository.save(tenant);
  }

  async findTenantBySlug(slug: string) {
    return this.tenantRepository.findOne({
      where: {
        slug,
      },
    });
  }

  async status() {
    const users = await this.userRepository.count();

    return {
      module: 'accounts',
      status: 'active',
      users,
    };
  }

  /**
   * Resolve x-user-sub against canonical identity (`app_user.cognito_sub`).
   * Cognito may be disabled; the column remains the external subject key.
   * Falls back to legacy TypeORM `users` only when that table still exists (local QA).
   */
  async findByCognitoSub(
    cognitoSub: string,
  ): Promise<AuthenticatedAccount | null> {
    const subject = cognitoSub.trim();
    if (!subject) return null;

    const canonical = await this.findByCognitoSubFromPrisma(subject);
    // Canonical row existed (active or not) — do not consult legacy users.
    if (canonical.hit) return canonical.account;

    return this.findByCognitoSubFromTypeOrm(subject);
  }

  /**
   * Resolve user account by email.
   * Checks canonical Prisma identity (`app_user.email`), auto-provisions approved demo accounts if needed,
   * and falls back to legacy TypeORM `users`.
   */
  async findByEmail(email: string): Promise<AuthenticatedAccount | null> {
    const subject = email.trim().toLowerCase();
    if (!subject) return null;

    const canonical = await this.findByEmailFromPrisma(subject);
    if (canonical.hit && canonical.account) return canonical.account;

    const provisioned = await this.ensureApprovedDemoUser(subject);
    if (provisioned) return provisioned;

    return this.findByEmailFromTypeOrm(subject);
  }

  private async findByEmailFromPrisma(
    email: string,
  ): Promise<{ hit: boolean; account: AuthenticatedAccount | null }> {
    if (!this.prisma.enabled) return { hit: false, account: null };
    try {
      const appUser = await this.prisma.raw.appUser.findFirst({
        where: {
          email: { equals: email, mode: 'insensitive' },
          deletedAt: null,
        },
        include: {
          tenant: true,
          userRoles: {
            include: { role: true },
          },
        },
      });
      if (!appUser) return { hit: false, account: null };
      if (appUser.status.trim().toUpperCase() !== 'ACTIVE') {
        return { hit: true, account: null };
      }
      if (appUser.tenant.deletedAt) return { hit: true, account: null };

      const primaryRole = appUser.userRoles[0]?.role;
      const permissions = appUser.userRoles.flatMap((ur) =>
        scopesToPermissionNames(ur.role.scopes),
      );
      const { firstName, lastName } = splitDisplayName(appUser.displayName);

      return {
        hit: true,
        account: {
          id: appUser.id,
          email: appUser.email,
          firstName,
          lastName,
          tenant: {
            id: appUser.tenant.id,
            name: appUser.tenant.name,
            slug: appUser.tenant.slug,
          },
          role: primaryRole
            ? { id: primaryRole.id, name: primaryRole.name }
            : {},
          permissions: [...new Set(permissions)],
        },
      };
    } catch (err) {
      if (isMissingRelationError(err)) return { hit: false, account: null };
      throw err;
    }
  }

  private async findByEmailFromTypeOrm(
    email: string,
  ): Promise<AuthenticatedAccount | null> {
    try {
      const user = await this.userRepository.findOne({
        where: { email },
        relations: {
          tenant: true,
          role: {
            permissions: {
              permission: true,
            },
          },
        },
      });

      if (!user || !user.isActive) {
        return null;
      }

      return {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        tenant: {
          id: user.tenant.id,
          name: user.tenant.name,
          slug: user.tenant.slug,
        },
        role: {
          id: user.role?.id,
          name: user.role?.name,
        },
        permissions:
          user.role?.permissions?.map((rp) => rp.permission.name) || [],
      };
    } catch (err) {
      if (isMissingRelationError(err)) return null;
      throw err;
    }
  }

  private async ensureApprovedDemoUser(
    email: string,
  ): Promise<AuthenticatedAccount | null> {
    /**
     * Demo / default-login auto-provisioning is ONLY active when the production
     * fallback tenant is explicitly configured via PRODUCTION_FALLBACK_TENANT_ID
     * (or PROD_FALLBACK_TENANT_ID). When the variable is absent or empty, every
     * login must resolve through a real database row — no auto-provisioning.
     */
    if (!getProductionFallbackTenantId()) return null;

    const lower = email.toLowerCase().trim();
    const approvedMap: Record<
      string,
      {
        roleKey: string;
        roleName: string;
        displayName: string;
        cognitoSub: string;
        scopes: string[];
      }
    > = {
      'demo@medexa.com': {
        roleKey: 'reviewer',
        roleName: 'Reviewer',
        displayName: 'Demo Reviewer',
        cognitoSub: 'demo-medexa-reviewer',
        scopes: [
          'eligibility:read',
          'eligibility:run',
          'eligibility:bypass',
          'preauth:read',
          'preauth:write',
          'preauth:submit',
          'preauth:approve',
          'agent:run',
          'claim:read',
          'claim:write',
          'claim:submit',
          'reconciliation:read',
          'reconciliation:write',
          'denial:read',
          'denial:write',
          'clinical:read',
          'clinical:write',
          'document:read',
          'document:write',
          'audit:read',
          'VIEW_PATIENT',
        ],
      },
      'admin@medexa.com': {
        roleKey: 'admin',
        roleName: 'Administrator',
        displayName: 'System Administrator',
        cognitoSub: 'admin-medexa-admin',
        scopes: [
          '*',
          'admin:*',
          'VIEW_USERS',
          'MANAGE_USERS',
          'VIEW_PATIENT',
          'AUDIT_READ',
        ],
      },
      'ast.developers@medexa.com': {
        roleKey: 'admin',
        roleName: 'Administrator',
        displayName: 'AST Developers',
        cognitoSub: 'ast-developers-admin',
        scopes: [
          '*',
          'admin:*',
          'VIEW_USERS',
          'MANAGE_USERS',
          'VIEW_PATIENT',
          'AUDIT_READ',
        ],
      },
    };

    const config = approvedMap[lower];
    if (!config) return null;

    const fallbackTenantId =
      getProductionFallbackTenantId() || '00000000-0000-4000-8000-000000000001';

    if (this.prisma.enabled) {
      try {
        const tenant = await this.prisma.raw.tenant.upsert({
          where: { id: fallbackTenantId },
          create: {
            id: fallbackTenantId,
            name: 'Medexa Production Clinic',
            slug: 'medexa-prod',
            status: 'ACTIVE',
            facilityLicense: 'DHA-F-PROD-0001',
            region: 'me-central-1',
          },
          update: { status: 'ACTIVE' },
        });

        const role = await this.prisma.raw.role.upsert({
          where: { key: config.roleKey },
          create: {
            key: config.roleKey,
            name: config.roleName,
            description: `${config.roleName} role`,
            scopes: config.scopes,
            isSystem: true,
          },
          update: {
            scopes: config.scopes,
          },
        });

        const appUser = await this.prisma.raw.appUser.upsert({
          where: { cognitoSub: config.cognitoSub },
          create: {
            tenantId: tenant.id,
            cognitoSub: config.cognitoSub,
            email: lower,
            displayName: config.displayName,
            status: 'ACTIVE',
          },
          update: {
            tenantId: tenant.id,
            email: lower,
            displayName: config.displayName,
            status: 'ACTIVE',
          },
        });

        await this.prisma.raw.userRole.upsert({
          where: {
            uniq_user_role: {
              tenantId: tenant.id,
              userId: appUser.id,
              roleId: role.id,
            },
          },
          create: {
            tenantId: tenant.id,
            userId: appUser.id,
            roleId: role.id,
          },
          update: {},
        });

        const { firstName, lastName } = splitDisplayName(appUser.displayName);
        return {
          id: appUser.id,
          email: appUser.email,
          firstName,
          lastName,
          tenant: {
            id: tenant.id,
            name: tenant.name,
            slug: tenant.slug,
          },
          role: { id: role.id, name: role.name },
          permissions: config.scopes,
        };
      } catch (err) {
        if (!isMissingRelationError(err)) throw err;
      }
    }

    const { firstName, lastName } = splitDisplayName(config.displayName);
    return {
      id: `soft:${config.cognitoSub}`,
      email: lower,
      firstName,
      lastName,
      tenant: {
        id: fallbackTenantId,
        name: 'Medexa Production Clinic',
        slug: 'medexa-prod',
      },
      role: { name: config.roleName },
      permissions: config.scopes,
    };
  }

  private async findByCognitoSubFromPrisma(
    cognitoSub: string,
  ): Promise<{ hit: boolean; account: AuthenticatedAccount | null }> {
    if (!this.prisma.enabled) return { hit: false, account: null };
    try {
      const appUser = await this.prisma.raw.appUser.findUnique({
        where: { cognitoSub },
        include: {
          tenant: true,
          userRoles: {
            include: { role: true },
          },
        },
      });
      if (!appUser) return { hit: false, account: null };
      if (appUser.deletedAt) return { hit: true, account: null };
      if (appUser.status.trim().toUpperCase() !== 'ACTIVE') {
        return { hit: true, account: null };
      }
      if (appUser.tenant.deletedAt) return { hit: true, account: null };

      const primaryRole = appUser.userRoles[0]?.role;
      const permissions = appUser.userRoles.flatMap((ur) =>
        scopesToPermissionNames(ur.role.scopes),
      );
      const { firstName, lastName } = splitDisplayName(appUser.displayName);

      return {
        hit: true,
        account: {
          id: appUser.id,
          email: appUser.email,
          firstName,
          lastName,
          tenant: {
            id: appUser.tenant.id,
            name: appUser.tenant.name,
            slug: appUser.tenant.slug,
          },
          role: primaryRole
            ? { id: primaryRole.id, name: primaryRole.name }
            : {},
          permissions: [...new Set(permissions)],
        },
      };
    } catch (err) {
      if (isMissingRelationError(err)) return { hit: false, account: null };
      throw err;
    }
  }

  private async findByCognitoSubFromTypeOrm(
    cognitoSub: string,
  ): Promise<AuthenticatedAccount | null> {
    try {
      const user = await this.userRepository.findOne({
        where: { cognitoSub },
        relations: {
          tenant: true,
          role: {
            permissions: {
              permission: true,
            },
          },
        },
      });

      if (!user || !user.isActive) {
        return null;
      }

      return {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        tenant: {
          id: user.tenant.id,
          name: user.tenant.name,
          slug: user.tenant.slug,
        },
        role: {
          id: user.role?.id,
          name: user.role?.name,
        },
        permissions:
          user.role?.permissions?.map((rp) => rp.permission.name) || [],
      };
    } catch (err) {
      // AWS / canonical DBs have app_user, not users — treat as not found.
      if (isMissingRelationError(err)) return null;
      throw err;
    }
  }

  async createUser(
    data: Partial<User> & {
      tenantId: string;
      roleId: string;
    },
  ) {
    const tenant = await this.tenantRepository.findOne({
      where: {
        id: data.tenantId,
      },
    });

    if (!tenant) {
      throw new Error('Tenant not found');
    }

    const role = await this.roleRepository.findOne({
      where: {
        id: data.roleId,
      },
    });

    if (!role) {
      throw new Error('Role not found');
    }

    const user = this.userRepository.create({
      cognitoSub: data.cognitoSub,
      email: data.email,
      firstName: data.firstName,
      lastName: data.lastName,
      tenant,
      role,
    });

    return this.userRepository.save(user);
  }

  async getTenants() {
    return this.tenantRepository.find();
  }

  async createRole(data: Partial<Role>) {
    const role = this.roleRepository.create(data);
    return this.roleRepository.save(role);
  }

  async createPermission(data: Partial<Permission>) {
    const permission = this.permissionRepository.create(data);
    return this.permissionRepository.save(permission);
  }

  async getPermissions() {
    return this.permissionRepository.find();
  }

  async getUsers() {
    const users = await this.userRepository.find({
      relations: {
        tenant: true,
        role: true,
      },
    });

    return users.map((user) => ({
      id: user.id,
      email: user.email,
      name: `${user.firstName} ${user.lastName}`,
      tenant: user.tenant?.name || null,
      role: user.role?.name || null,
      isActive: user.isActive,
      createdAt: user.createdAt,
    }));
  }

  async getUserById(id: string) {
    const user = await this.userRepository.findOne({
      where: {
        id,
      },
      relations: {
        tenant: true,
        role: true,
      },
    });

    if (!user) {
      throw new Error('User not found');
    }

    return {
      id: user.id,
      email: user.email,
      name: `${user.firstName} ${user.lastName}`,
      tenant: user.tenant?.name || null,
      role: user.role?.name || null,
      isActive: user.isActive,
      createdAt: user.createdAt,
    };
  }

  async updateUser(id: string, data: Partial<User>) {
    await this.userRepository.update(id, data);
    return this.getUserById(id);
  }

  async updateUserStatus(id: string, isActive: boolean) {
    await this.userRepository.update(id, {
      isActive,
    });

    return this.getUserById(id);
  }

  async assignPermissionToRole(roleId: string, permissionId: string) {
    const role = await this.roleRepository.findOne({
      where: {
        id: roleId,
      },
    });

    if (!role) {
      throw new Error('Role not found');
    }

    const permission = await this.permissionRepository.findOne({
      where: {
        id: permissionId,
      },
    });

    if (!permission) {
      throw new Error('Permission not found');
    }

    const mapping = this.rolePermissionRepository.create({
      role,
      permission,
    });

    return this.rolePermissionRepository.save(mapping);
  }
}

function splitDisplayName(displayName: string): {
  firstName: string;
  lastName: string;
} {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: '' };
  return {
    firstName: parts[0],
    lastName: parts.slice(1).join(' '),
  };
}

function scopesToPermissionNames(scopes: unknown): string[] {
  let value = scopes;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function isMissingRelationError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code)
      : '';
  return (
    code === '42P01' ||
    code === 'P2021' ||
    /relation ["'].+["'] does not exist/i.test(message) ||
    /does not exist in the current database/i.test(message)
  );
}
