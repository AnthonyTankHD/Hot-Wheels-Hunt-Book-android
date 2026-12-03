declare module "*.css";
declare module "*.png";
declare module "*.jpg";
declare module "*.jpeg";
declare module "*.mp3";
declare module "*.json" {
  const value: any;
  export default value;
}
declare module "*.htm" {
  const url: string;
  export default url;
}
