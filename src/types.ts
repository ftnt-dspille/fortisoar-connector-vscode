export interface InfoJsonOperation {
  operation: string;
  title?: string;
  description?: string;
  parameters?: InfoJsonParam[];
}

export interface InfoJsonParam {
  name: string;
  title?: string;
  type?: string;
  required?: boolean;
  value?: unknown;
  options?: unknown[];
  tooltip?: string;
  description?: string;
  // Conditional fields keyed by the parent field's selected value.
  // Only the group whose key matches the parent's current value is shown +
  // submitted; all others are hidden and excluded from required validation.
  onchange?: Record<string, InfoJsonParam[]>;
}

export interface InfoJsonConfiguration {
  fields?: InfoJsonParam[];
}

export interface InfoJson {
  name: string;
  label?: string;
  version: string;
  operations?: InfoJsonOperation[];
  configuration?: InfoJsonConfiguration;
  [key: string]: unknown;
}

export interface RegisteredConnector {
  name: string;
  version: string;
  path: string;
  lastRunOperation?: string;
  lastParams?: Record<string, Record<string, unknown>>;
  // Single connector-level config (named "default"). Multi-config is a v2 feature.
  config?: Record<string, unknown>;
}

export interface LocalData {
  connectors: RegisteredConnector[];
  lastRun?: { connectorName: string; operationName: string };
}
