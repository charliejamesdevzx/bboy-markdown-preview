// The package ships no type declarations. This covers only what is used here.
declare module 'sanitize-html' {
  interface Options {
    allowedTags: string[];
    allowedAttributes: Record<string, string[]>;
    allowedClasses: Record<string, string[]>;
    allowedSchemes: string[];
    allowedSchemesByTag: Record<string, string[]>;
    allowProtocolRelative: boolean;
    transformTags: Record<
      string,
      (
        tagName: string,
        attribs: Record<string, string>,
      ) => { tagName: string; attribs: Record<string, string> }
    >;
  }
  export default function sanitizeHtml(html: string, options: Options): string;
}
