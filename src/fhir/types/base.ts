/** Shared FHIR R4 building blocks (JSON-shaped). */

export type Coding = {
  system?: string;
  code?: string;
  display?: string;
};

export type CodeableConcept = {
  coding?: Coding[];
  text?: string;
};

export type Identifier = {
  system?: string;
  value?: string;
  use?: string;
};

export type Reference = {
  reference?: string;
  type?: string;
  identifier?: Identifier;
  display?: string;
};

export type Period = {
  start?: string | null;
  end?: string | null;
};

export type Quantity = {
  value?: number;
};

export type Money = {
  value?: number;
  currency?: string;
};

export type Meta = {
  versionId?: string;
  profile?: string[];
};

export type Extension = {
  url: string;
  valueString?: string;
  valueBoolean?: boolean;
  valueDecimal?: number;
  valueInteger?: number;
  valueCode?: string;
  valueDate?: string;
  valueIdentifier?: Identifier;
  valueMoney?: Money;
};

export type HumanName = {
  use?: string;
  text?: string;
  family?: string;
  given?: string[];
};

export type ContactPoint = {
  system?: string;
  value?: string;
  use?: string;
};

export type Address = {
  use?: string;
  city?: string;
};

export type FhirResourceBase = {
  resourceType: string;
  id?: string;
  meta?: Meta;
  identifier?: Identifier[];
  extension?: Extension[];
};

/** Strip undefined for stable JSON compare / dump. */
export function dump<T extends Record<string, unknown>>(resource: T): T {
  return JSON.parse(JSON.stringify(resource)) as T;
}

export function tenantExtension(tenantId: string): Extension {
  return {
    url: 'https://fhir.medexa.ai/StructureDefinition/tenant-id',
    valueIdentifier: {
      system: 'https://fhir.medexa.ai/identifier/tenant-id',
      value: tenantId,
    },
  };
}
