import { matchAccounts, savedAccounts } from './accounts.js';
import { Session } from './api.js';
import { readLink, type ProjectLink } from './project-link.js';
import { UserError, fail } from './user-error.js';

export interface Tenant { id: string; name: string }
export interface Project { id: string; name: string; tenantId: string; repository: string | null }

export interface Worker { id: string; name: string; status: string; tenantId: string }

export interface ConnectOptions {
  account?: string;
  /** A tenant's id or name. */
  tenant?: string;
}

/** One of `items` by id or name; the names it could have been when there is none. */
export function pick<T extends { id: string; name: string }>(items: readonly T[], wanted: string, kind: string): T {
  const exact = items.filter((i) => i.id === wanted || i.name === wanted);
  const found = exact.length ? exact : items.filter((i) => i.name.toLowerCase() === wanted.toLowerCase());
  if (found.length === 1) return found[0];
  if (found.length > 1) return fail(`${found.length} ${kind}s are named "${wanted}". Use an id: ${found.map((i) => i.id).join(', ')}`);
  return fail(`No ${kind} "${wanted}". There are: ${items.map((i) => i.name).join(', ') || 'none'}`);
}

/** A signed-in account, and the part of it a command works in. */
export class Workspace {
  private constructor(
    readonly session: Session,
    readonly tenants: readonly Tenant[],
    readonly link: ProjectLink | null,
    /** Set when a linked repository or `--tenant` narrows the command to one. */
    private readonly only: Tenant | null,
  ) {}

  /** `ignoreLink` is for writing the link: one that is broken or points elsewhere must not be in the way. */
  static async connect(opts: ConnectOptions, { ignoreLink = false } = {}): Promise<Workspace> {
    const accounts = savedAccounts();
    if (accounts.length === 0) fail('Not signed in. Run `clustercode accounts add`.');
    const link = ignoreLink ? null : readLink();

    let candidates = accounts;
    if (opts.account) {
      candidates = matchAccounts(accounts, opts.account);
      if (candidates.length !== 1) {
        fail(`${candidates.length ? 'Several accounts match' : 'No saved account matches'} "${opts.account}". Saved: ${accounts.map((a) => a.email).join(', ')}. Run \`clustercode accounts add\` to add one.`);
      }
    } else if (!link) {
      candidates = accounts.slice(0, 1);
    }

    const problems: string[] = [];
    let found: Workspace | undefined;
    for (const account of candidates) {
      let session: Session | undefined;
      try {
        session = await Session.open(account);
        const tenants = await session.get<Tenant[]>('/api/tenants');
        if (!link) {
          const only = opts.tenant ? pick(tenants, opts.tenant, 'tenant') : tenants.length === 1 ? tenants[0] : null;
          return new Workspace(session, tenants, null, only);
        }
        const linked = tenants.find((t) => t.id === link.tenantId);
        if (linked) {
          found = new Workspace(session, tenants, link, linked);
          break;
        }
        problems.push(`${account.email}: cannot see it`);
      } catch (e) {
        await session?.close();
        // Without a link there is one candidate, and this is what went wrong with it.
        if (!link || !(e instanceof UserError)) throw e;
        problems.push(`${account.email}: ${e.message}`);
        continue;
      }
      await session.close();
    }
    if (found) {
      const { only, session } = found;
      if (!opts.tenant || opts.tenant === only?.id || opts.tenant === only?.name) return found;
      await session.close();
      fail(`This repository is linked to ${link?.projectName}, in tenant ${only?.name}. Run this in another folder to work elsewhere.`);
    }
    return fail(`No saved account can use this repository's project, ${link?.projectName}. Run \`clustercode accounts add\` and sign in with the right one.\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }

  /** The tenant something new goes into. Only then does it have to be one. */
  tenant(): Tenant {
    return this.only ?? fail(`${this.session.email} has ${this.tenants.length} tenants. Add --tenant with one of these:\n${this.tenants.map((t) => `  ${t.name}  ${t.id}`).join('\n')}`);
  }

  /** What of `items` belongs here: one tenant's when it is narrowed to one, else all. */
  within<T extends { tenantId?: string | null }>(items: readonly T[]): T[] {
    return this.only ? items.filter((i) => i.tenantId === this.only?.id) : [...items];
  }

  tenantName(id: string | null | undefined): string {
    return this.tenants.find((t) => t.id === id)?.name ?? '-';
  }

  /** True when a list mixes tenants, and so has to say which is which. */
  get mixed(): boolean {
    return this.only === null;
  }

  url(path: string): string {
    return this.session.baseUrl + path;
  }

  /** Said after every change, so that a wrong account is noticed at once. */
  get where(): string {
    return `[${this.session.email} at ${this.session.baseUrl}]`;
  }

  async projects(): Promise<Project[]> {
    return this.within(await this.session.pages<Project>('/api/projects', 'projects'));
  }

  async workers(): Promise<Worker[]> {
    return this.within((await this.session.get<{ workers: Worker[] }>('/api/workers')).workers);
  }

  /** The named project, else the linked one, else none. */
  async project(name?: string): Promise<Project | null> {
    if (name) return pick(await this.projects(), name, 'project');
    if (!this.link) return null;
    return (await this.session.get<{ project: Project }>(`/api/projects/${this.link.projectId}`)).project;
  }
}
