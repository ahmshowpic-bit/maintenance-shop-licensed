import { Card } from '@/components/ui/card';

/** Placeholder shown by a section page until its owner replaces the page file. */
export function ComingSoon({ title }: { title: string }) {
  return (
    <Card className="p-10 text-center">
      <h1 className="text-xl font-extrabold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">هذا القسم قيد البناء</p>
    </Card>
  );
}
