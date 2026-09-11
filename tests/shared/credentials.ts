import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

export type CredentialScope = 'main' | 'pms' | 'budgetchange' | 'powerrace' | 'itticketing';

export type TestCredential = {
  key: string;
  role: string;
  username: string;
  password: string;
  domain?: string;
  access?: {
    fEng40: boolean;
    fEng41: boolean;
  };
  budgetChangeAccess?: {
    bjpDept: boolean;
    bjsReimbursable: boolean;
    bjsNonReimbursable: boolean;
  };
};

type EnvMap = Record<string, string>;

const envFileByScope: Record<CredentialScope, string> = {
  main: 'env.main.test',
  pms: 'env.pms.test',
  budgetchange: '.env.budgetchange.test',
  powerrace: 'env.powerrace.test',
  itticketing: 'env.itticketing.test'
};

export function getMainCredential(key?: string): TestCredential {
  const env = readCredentialEnv('main');
  return getCredential(env, 'MAIN', key ?? env.MAIN_DEFAULT_USER ?? 'admin');
}

export function getPmsCredential(key?: string): TestCredential {
  const env = readCredentialEnv('pms');
  return getCredential(env, 'PMS', key ?? env.PMS_DEFAULT_USER ?? 'applicant');
}

export function getAllPmsCredentials(): TestCredential[] {
  const env = readCredentialEnv('pms');
  return getCredentialKeys(env, 'PMS').map((key) => getCredential(env, 'PMS', key));
}

export function getBudgetChangeCredential(key?: string): TestCredential {
  const env = readCredentialEnv('budgetchange');
  return getCredential(env, 'BUDGETCHANGE', key ?? env.BUDGETCHANGE_DEFAULT_USER ?? 'applicant_dept_mgr_bjs');
}

export function getAllBudgetChangeCredentials(): TestCredential[] {
  const env = readCredentialEnv('budgetchange');
  return getCredentialKeys(env, 'BUDGETCHANGE').map((key) => getCredential(env, 'BUDGETCHANGE', key));
}

export function getPowerRaceCredential(key?: string): TestCredential {
  const env = readCredentialEnv('powerrace');
  return getCredential(env, 'POWERRACE', key ?? env.POWERRACE_DEFAULT_USER ?? 'risk_creator');
}

export function getAllPowerRaceCredentials(): TestCredential[] {
  const env = readCredentialEnv('powerrace');
  return getCredentialKeys(env, 'POWERRACE').map((key) => getCredential(env, 'POWERRACE', key));
}

export function getItTicketingCredential(key?: string): TestCredential {
  const env = readCredentialEnv('itticketing');
  return getCredential(env, 'ITTICKETING', key ?? env.ITTICKETING_DEFAULT_USER ?? 'member');
}

export function getAllItTicketingCredentials(): TestCredential[] {
  const env = readCredentialEnv('itticketing');
  return getCredentialKeys(env, 'ITTICKETING').map((key) =>
    getCredential(env, 'ITTICKETING', key)
  );
}

function readCredentialEnv(scope: CredentialScope): EnvMap {
  const filePath = path.resolve(process.cwd(), envFileByScope[scope]);

  if (!existsSync(filePath)) {
    throw new Error(`Missing ${envFileByScope[scope]} in ${process.cwd()}`);
  }

  return parseEnvFile(readFileSync(filePath, 'utf8'));
}

function parseEnvFile(content: string): EnvMap {
  return content.split(/\r?\n/).reduce<EnvMap>((env, rawLine) => {
    const line = rawLine.trim();

    if (!line || line.startsWith('#')) {
      return env;
    }

    const separatorIndex = line.indexOf('=');

    if (separatorIndex === -1) {
      return env;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = stripOptionalQuotes(line.slice(separatorIndex + 1).trim());

    env[key] = value;
    return env;
  }, {});
}

function getCredential(
  env: EnvMap,
  scopePrefix: 'MAIN' | 'PMS' | 'BUDGETCHANGE' | 'POWERRACE' | 'ITTICKETING',
  key: string
): TestCredential {
  const token = toEnvToken(key);
  const prefix = `${scopePrefix}_USER_${token}`;
  const domain = optionalEnv(env, `${prefix}_DOMAIN`);
  const credential = {
    key: key.trim(),
    role: requiredEnv(env, `${prefix}_ROLE`),
    username: requiredEnv(env, `${prefix}_USERNAME`),
    password: requiredEnv(env, `${prefix}_PASSWORD`),
    ...(domain ? { domain } : {})
  };

  if (scopePrefix !== 'PMS') {
    if (scopePrefix !== 'BUDGETCHANGE') {
      return credential;
    }

    return {
      ...credential,
      budgetChangeAccess: {
        bjpDept: env[`${prefix}_BJP_DEPT`] === 'Y',
        bjsReimbursable: env[`${prefix}_BJS_REIMBURSABLE`] === 'Y',
        bjsNonReimbursable: env[`${prefix}_BJS_NON_REIMBURSABLE`] === 'Y'
      }
    };
  }

  return {
    ...credential,
    access: {
      fEng40: env[`${prefix}_F_ENG_40`] === 'Y',
      fEng41: env[`${prefix}_F_ENG_41`] === 'Y'
    }
  };
}

function getCredentialKeys(
  env: EnvMap,
  scopePrefix: 'MAIN' | 'PMS' | 'BUDGETCHANGE' | 'POWERRACE' | 'ITTICKETING'
): string[] {
  const value = requiredEnv(env, `${scopePrefix}_USER_KEYS`);
  return value.split(',').map((key) => key.trim()).filter(Boolean);
}

function requiredEnv(env: EnvMap, key: string): string {
  const value = env[key];

  if (!value) {
    throw new Error(`Missing required test credential value: ${key}`);
  }

  return value;
}

function optionalEnv(env: EnvMap, key: string): string | undefined {
  const value = env[key];
  return value ? value : undefined;
}

function stripOptionalQuotes(value: string): string {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}

function toEnvToken(key: string): string {
  return key.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
}
