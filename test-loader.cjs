const ts = require("typescript"),
  fs = require("node:fs"),
  Module = require("node:module");
module.exports = (sdk = {}) => {
  const load = Module._load;
  Module._load = function (name, ...args) {
    if (name === "@getpaseo/plugin/client") return sdk;
    if (name === "@getpaseo/plugin/client/ui")
      return {
        Action: "Action",
        Select: "Select",
        useToast: () => ({
          error: (message) => {
            throw Error(message);
          },
        }),
        ScrollView: "ScrollView",
        TextInput: "TextInput",
        AgentChat: "AgentChat",
        SettingsSelect: "SettingsSelect",
        Icon: "Icon",
      };
    if (name === "react-native") return new Proxy({}, { get: (_, k) => k });
    return load.call(this, name, ...args);
  };
  require.extensions[".ts"] = require.extensions[".tsx"] = (mod, path) =>
    mod._compile(
      ts.transpileModule(fs.readFileSync(path, "utf8"), {
        compilerOptions: {
          module: ts.ModuleKind.CommonJS,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          esModuleInterop: true,
        },
      }).outputText,
      path,
    );
};
