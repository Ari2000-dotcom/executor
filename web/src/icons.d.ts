// lucide-solid ships a few icons without their type files; this covers those. The code itself is all there.
declare module "lucide-solid/icons/*" {
  const icon: import("lucide-solid").LucideIcon;
  export default icon;
}
