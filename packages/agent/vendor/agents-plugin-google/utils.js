import { llm, log } from "@livekit/agents";
import { GeminiTool } from "./tools.js";
function convertJSONSchemaToOpenAPISchema(jsonSchema) {
  if (jsonSchema == null || isEmptyObjectSchema(jsonSchema)) {
    return void 0;
  }
  if (typeof jsonSchema === "boolean") {
    return { type: "boolean", properties: {} };
  }
  const {
    type,
    description,
    required,
    properties,
    items,
    allOf,
    anyOf,
    oneOf,
    format,
    const: constValue,
    minLength,
    enum: enumValues
  } = jsonSchema;
  const result = {};
  if (description) result.description = description;
  if (required) result.required = required;
  if (format) result.format = format;
  if (constValue !== void 0) {
    result.enum = [constValue];
  }
  if (type) {
    if (Array.isArray(type)) {
      if (type.includes("null")) {
        result.type = type.filter((t) => t !== "null")[0];
        result.nullable = true;
      } else {
        result.type = type;
      }
    } else if (type === "null") {
      result.type = "null";
    } else {
      result.type = type;
    }
  }
  if (enumValues !== void 0) {
    result.enum = enumValues;
  }
  if (properties != null) {
    result.properties = Object.entries(properties).reduce(
      (acc, [key, value]) => {
        acc[key] = convertJSONSchemaToOpenAPISchema(value);
        return acc;
      },
      {}
    );
    result.propertyOrdering = Object.keys(properties);
  }
  if (items) {
    result.items = Array.isArray(items) ? items.map(convertJSONSchemaToOpenAPISchema) : convertJSONSchemaToOpenAPISchema(items);
  }
  if (allOf) {
    result.allOf = allOf.map(convertJSONSchemaToOpenAPISchema);
  }
  if (anyOf) {
    if (anyOf.some((schema) => typeof schema === "object" && (schema == null ? void 0 : schema.type) === "null")) {
      const nonNullSchemas = anyOf.filter(
        (schema) => !(typeof schema === "object" && (schema == null ? void 0 : schema.type) === "null")
      );
      if (nonNullSchemas.length === 1) {
        const converted = convertJSONSchemaToOpenAPISchema(
          nonNullSchemas[0]
        );
        if (typeof converted === "object") {
          result.nullable = true;
          Object.assign(result, converted);
        }
      } else {
        result.anyOf = nonNullSchemas.map(convertJSONSchemaToOpenAPISchema);
        result.nullable = true;
      }
    } else {
      result.anyOf = anyOf.map(convertJSONSchemaToOpenAPISchema);
    }
  }
  if (oneOf) {
    result.oneOf = oneOf.map(convertJSONSchemaToOpenAPISchema);
  }
  if (minLength !== void 0) {
    result.minLength = minLength;
  }
  return result;
}
function isEmptyObjectSchema(jsonSchema) {
  return jsonSchema != null && typeof jsonSchema === "object" && jsonSchema.type === "object" && (jsonSchema.properties == null || Object.keys(jsonSchema.properties).length === 0) && !jsonSchema.additionalProperties;
}
function validateGeminiSchema(schema) {
  if (typeof schema === "boolean") return;
  for (const field of [
    "maxItems",
    "maxLength",
    "maxProperties",
    "minItems",
    "minLength",
    "minProperties",
    "maximum",
    "minimum"
  ]) {
    if (schema[field] !== void 0 && typeof schema[field] !== "number") {
      throw new TypeError(`${field} must be a number`);
    }
  }
  if (schema.properties) {
    for (const property of Object.values(schema.properties)) {
      validateGeminiSchema(property);
    }
  }
  if (schema.items) {
    const items = Array.isArray(schema.items) ? schema.items : [schema.items];
    for (const item of items) validateGeminiSchema(item);
  }
  for (const alternatives of [schema.allOf, schema.anyOf, schema.oneOf]) {
    if (alternatives) {
      for (const alternative of alternatives) validateGeminiSchema(alternative);
    }
  }
}
function toFunctionDeclarations(toolCtx, useParametersJsonSchema = true) {
  const functionDeclarations = [];
  for (const [name, tool] of llm.sortedToolEntries(toolCtx)) {
    try {
      const { description, parameters } = tool;
      const jsonSchema = llm.toJsonSchema(parameters, false);
      const schemaCopy = JSON.parse(JSON.stringify(jsonSchema));
      const declaration = {
        name,
        description
      };
      if (useParametersJsonSchema) {
        declaration.parametersJsonSchema = isEmptyObjectSchema(schemaCopy) ? void 0 : schemaCopy;
      } else {
        declaration.parameters = convertJSONSchemaToOpenAPISchema(schemaCopy);
        if (declaration.parameters) {
          validateGeminiSchema(declaration.parameters);
        }
      }
      functionDeclarations.push(declaration);
    } catch (cause) {
      throw new Error(`tool ${name} has a schema Gemini rejected`, { cause });
    }
  }
  return functionDeclarations;
}
function toToolsConfig({
  toolCtx,
  geminiTools,
  toolBehavior,
  allowMixedTools = true,
  useParametersJsonSchema = true
}) {
  const tools = [];
  let hasFunctionTools = false;
  if (toolCtx) {
    const functionDeclarations = toFunctionDeclarations(toolCtx, useParametersJsonSchema);
    if (functionDeclarations.length > 0) {
      hasFunctionTools = true;
      tools.push({
        functionDeclarations: toolBehavior !== void 0 ? functionDeclarations.map((declaration) => ({
          ...declaration,
          behavior: toolBehavior
        })) : functionDeclarations
      });
    }
  }
  const providerTools = [];
  if (geminiTools !== void 0) {
    providerTools.push(geminiTools);
  }
  if (toolCtx !== void 0) {
    for (const tool of toolCtx.providerTools) {
      if (tool instanceof GeminiTool) {
        providerTools.push(tool.toToolConfig());
      }
    }
  }
  if (hasFunctionTools && providerTools.length > 0 && !allowMixedTools) {
    log().warn(
      "ignoring provider tools; combining them with function tools requires the Gemini 3 Developer API (Vertex AI is not supported)"
    );
    return [tools.length > 0 ? tools : void 0, false];
  }
  tools.push(...providerTools);
  return [tools.length > 0 ? tools : void 0, hasFunctionTools && providerTools.length > 0];
}
const DEFAULT_GEMINI_API_VERSION = "v1beta";
function withDefaultApiVersion(options) {
  var _a, _b, _c;
  if (options.apiVersion || ((_a = options.httpOptions) == null ? void 0 : _a.apiVersion)) return options;
  const env = (_b = process.env.GOOGLE_GENAI_USE_ENTERPRISE ?? process.env.GOOGLE_GENAI_USE_VERTEXAI) == null ? void 0 : _b.trim().toLowerCase();
  const enterprise = options.enterprise ?? options.vertexai ?? env === "true";
  const envVersion = (_c = process.env.GOOGLE_GENAI_API_VERSION) == null ? void 0 : _c.trim();
  const developerApiVersion = !envVersion || envVersion === "beta" ? DEFAULT_GEMINI_API_VERSION : envVersion;
  const apiVersion = enterprise ? "v1beta1" : developerApiVersion;
  return { ...options, httpOptions: { ...options.httpOptions, apiVersion } };
}
export {
  convertJSONSchemaToOpenAPISchema,
  toFunctionDeclarations,
  toToolsConfig,
  withDefaultApiVersion
};
