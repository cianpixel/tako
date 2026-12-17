import React, {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import * as Dialog from 'radix-ui/dialog';
import * as Menu from '@radix-ui/react-menu';
import * as Popover from 'radix-ui/popover';
const MenuContent = Menu.Content as React.ComponentType<
  React.ComponentProps<typeof Menu.Content> & { onOpenAutoFocus?: (event: Event) => void }
>;
let lastMenuOpener: HTMLElement | null = null;

export function menuTrigger(activate: (event: React.MouseEvent<HTMLButtonElement>) => void) {
  return {
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || event.ctrlKey) return;
      event.preventDefault();
      activate(event as unknown as React.MouseEvent<HTMLButtonElement>);
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      if (event.detail === 0) activate(event);
    },
  };
}

/** Preserve content data while Radix owns the exit animation and unmount. */
type OverlayLifecycle = {
  open: boolean;
  nodes: Set<HTMLElement>;
  finish: () => void;
  parent: OverlayLifecycle | null;
};
const OverlayLifecycleContext = createContext<OverlayLifecycle | null>(null);
export const useOverlayOpen = () => useContext(OverlayLifecycleContext)?.open ?? true;
export function RetainedOverlay({ children }: { children: React.ReactNode }) {
  const parentOpen = useOverlayOpen();
  const parent = useContext(OverlayLifecycleContext);
  const visible = React.isValidElement(children) ? children : null;
  const previous = useRef<React.ReactElement | null>(null);
  const [, refresh] = useState(0);
  if (visible) previous.current = visible;
  const current = useRef<React.ReactNode>(visible);
  current.current = parentOpen && visible;
  const nodes = useRef(new Set<HTMLElement>());
  const finish = useCallback(() => {
    if (!current.current && nodes.current.size === 0 && previous.current) {
      previous.current = null;
      refresh((value) => value + 1);
    }
  }, []);
  useLayoutEffect(() => {
    if (!visible) queueMicrotask(finish);
  }, [!!visible, finish]);
  return (
    <OverlayLifecycleContext.Provider
      value={{ open: parentOpen && !!visible, nodes: nodes.current, finish, parent }}
    >
      {visible || previous.current}
    </OverlayLifecycleContext.Provider>
  );
}
function useOverlayRef(
  local: React.MutableRefObject<HTMLElement | null>,
  external?: React.Ref<HTMLElement>
) {
  const context = useContext(OverlayLifecycleContext);
  const latest = useRef({ context, external });
  latest.current = { context, external };
  const owners = useRef<OverlayLifecycle[]>([]);
  return useCallback(
    (element: HTMLElement | null) => {
      const { context, external } = latest.current;
      if (local.current) for (const owner of owners.current) owner.nodes.delete(local.current);
      local.current = element;
      if (element) {
        owners.current = [];
        let owner = context;
        while (owner) {
          owner.nodes.add(element);
          owners.current.push(owner);
          owner = owner.parent;
        }
      } else {
        for (const owner of owners.current) queueMicrotask(owner.finish);
        owners.current = [];
      }
      if (typeof external === 'function') external(element);
      else if (external) (external as React.MutableRefObject<HTMLElement | null>).current = element;
    },
    [local]
  );
}

const returnFocus = (event: Event, content: HTMLElement | null, target: HTMLElement | null) => {
  event.preventDefault();
  const active = document.activeElement;
  if (active && active !== document.body && !content?.contains(active)) return;
  if (target?.isConnected) target.focus({ preventScroll: true });
};

function headingText(node: React.ReactNode): string {
  let value = '';
  React.Children.forEach(node, (child) => {
    if (!React.isValidElement(child)) return;
    const element = child as React.ReactElement<{ children?: React.ReactNode }>;
    if (typeof element.type === 'string' && /^h[1-6]$/.test(element.type))
      value = React.Children.toArray(element.props.children)
        .filter((item) => typeof item === 'string' || typeof item === 'number')
        .join('');
    else if (!value) value = headingText(element.props.children);
  });
  return value;
}
export function ModalSurface({
  open = true,
  onClose,
  busy = false,
  suspended = false,
  title,
  className = '',
  initialFocus,
  onAfterClose,
  onEscapeKeyDown,
  children,
  ...props
}: {
  open?: boolean;
  onClose: () => void;
  busy?: boolean;
  suspended?: boolean;
  title?: string;
  className?: string;
  initialFocus?: React.RefObject<HTMLElement | null>;
  onAfterClose?: () => void;
  children: React.ReactElement;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  [key: string]: unknown;
}) {
  open = useOverlayOpen() && open;
  delete props.onClick;
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) {
    const active = document.activeElement as HTMLElement | null;
    opener.current = active?.closest('[data-tako-menu]') ? lastMenuOpener || active : active;
  }
  wasOpen.current = open;
  const content = useRef<HTMLElement | null>(null);
  const child = children as React.ReactElement<
    React.HTMLAttributes<HTMLElement> & { ref?: React.Ref<HTMLElement> }
  >;
  const originalRef = child.props.ref;
  const setRef = useOverlayRef(content, originalRef);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy && !suspended) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay asChild>
          <div className={`${className} radix-overlay-backdrop`} data-tako-overlay="true">
            <Dialog.Content
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(event) => {
                if (!opener.current) opener.current = document.activeElement as HTMLElement | null;
                if (initialFocus?.current) {
                  event.preventDefault();
                  initialFocus.current.focus();
                }
              }}
              onCloseAutoFocus={(event) => {
                returnFocus(event, content.current, opener.current);
                if (!open) onAfterClose?.();
              }}
              onEscapeKeyDown={(event) => {
                onEscapeKeyDown?.(event);
                if (busy || suspended || event.isComposing) event.preventDefault();
              }}
              onInteractOutside={(event) => {
                if (busy || suspended) event.preventDefault();
              }}
            >
              {React.cloneElement(
                child,
                {
                  ...props,
                  ref: setRef,
                  className: `${child.props.className || ''} radix-dialog-content`,
                },
                <>
                  <Dialog.Title className="sr-only">
                    {title ||
                      String(props['aria-label'] || '') ||
                      headingText(child.props.children) ||
                      'Dialog'}
                  </Dialog.Title>
                  {child.props.children}
                </>
              )}
            </Dialog.Content>
          </div>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export type OverlayAnchor = {
  anchor?: HTMLElement | null;
  point?: { x: number; y: number };
  anchorOffset?: { x: number; y: number };
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  holdPosition?: boolean;
};
function useVirtualAnchor(
  { anchor, point, holdPosition, anchorOffset }: OverlayAnchor,
  open: boolean
) {
  const held = useRef<DOMRect | null>(null);
  const wasOpen = useRef(false);
  const latest = useRef({ anchor, point, holdPosition, anchorOffset });
  latest.current = { anchor, point, holdPosition, anchorOffset };
  if (open && !wasOpen.current)
    held.current =
      anchor?.getBoundingClientRect() || new DOMRect(point?.x || 0, point?.y || 0, 0, 0);
  wasOpen.current = open;
  const virtual = useRef({
    getBoundingClientRect: () => {
      const current = latest.current;
      if (current.anchor && current.anchorOffset) {
        const rect = current.anchor.getBoundingClientRect();
        return new DOMRect(
          rect.left + current.anchorOffset.x,
          rect.top + current.anchorOffset.y,
          0,
          0
        );
      }
      return current.holdPosition && held.current
        ? held.current
        : current.anchor?.getBoundingClientRect() ||
            new DOMRect(current.point?.x || 0, current.point?.y || 0, 0, 0);
    },
    contextElement: anchor || undefined,
  });
  virtual.current.contextElement = anchor || undefined;
  return virtual;
}

/** Legacy row markup is slotted into real Radix items without changing its actions. */
function menuItems(children: React.ReactNode): React.ReactNode {
  return React.Children.map(children, (node) => {
    if (!React.isValidElement(node)) return node;
    const element = node as React.ReactElement<Record<string, any>>;
    if (
      [
        MenuSub,
        Menu.Sub,
        Menu.SubTrigger,
        MenuSubContent,
        Menu.Item,
        Menu.CheckboxItem,
        Menu.RadioItem,
      ].includes(element.type as any)
    )
      return element;
    if (typeof element.type !== 'string' && element.type !== React.Fragment)
      return element.props.children
        ? React.cloneElement(element, {}, menuItems(element.props.children))
        : element;
    if (element.type === 'input' || element.type === 'textarea' || element.type === 'select')
      return React.cloneElement(element, {
        onKeyDown: (event: React.KeyboardEvent) => {
          element.props.onKeyDown?.(event);
          event.stopPropagation();
        },
      });
    if (element.type === 'button') {
      const checkbox = element.props.role === 'menuitemcheckbox';
      const Child = checkbox ? Menu.CheckboxItem : Menu.Item;
      return (
        <Child
          asChild
          disabled={element.props.disabled}
          checked={checkbox ? element.props['aria-checked'] : undefined}
          onSelect={(event) => {
            if (checkbox || element.props.onClick || element.props['data-keep-open'])
              event.preventDefault();
          }}
        >
          {element}
        </Child>
      );
    }
    return element.props.children
      ? React.cloneElement(element, {}, menuItems(element.props.children))
      : element;
  });
}

export const MenuItem = Menu.Item;
export const MenuCheckboxItem = Menu.CheckboxItem;
export function MenuSub({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Menu.Sub open={open} onOpenChange={setOpen}>
      {children}
    </Menu.Sub>
  );
}
export const MenuSubTrigger = React.forwardRef<
  React.ComponentRef<typeof Menu.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof Menu.SubTrigger>
>(({ onPointerMove, ...props }, ref) => (
  <Menu.SubTrigger
    {...props}
    ref={ref}
    onPointerMove={(event) => {
      onPointerMove?.(event);
      if (innerWidth < 600) event.preventDefault();
    }}
  />
));
export function MenuSubContent({
  children,
  className = '',
  ...props
}: React.ComponentProps<typeof Menu.SubContent>) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [shift, setShift] = useState(0);
  const shiftRef = useRef(0);
  const correct = useCallback(() => {
    if (!element) return;
    const left = element.parentElement?.getBoundingClientRect().left ?? 0;
    const next = Math.max(8, Math.min(left, innerWidth - element.offsetWidth - 8)) - left;
    shiftRef.current = next;
    setShift(next);
  }, [element]);
  useLayoutEffect(() => {
    if (!element) return;
    const wrapper = element.parentElement;
    const observer = new MutationObserver(correct);
    if (wrapper) observer.observe(wrapper, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', correct);
    correct();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', correct);
    };
  }, [element, correct]);
  return (
    <Menu.Portal>
      <Menu.SubContent
        {...props}
        onFocusOutside={(event) => {
          props.onFocusOutside?.(event);
          if (innerWidth < 600 && (event.target as HTMLElement).getAttribute('role') === 'menu') {
            event.preventDefault();
            queueMicrotask(() => element?.focus({ preventScroll: true }));
          }
        }}
        aria-labelledby={props['aria-label'] ? undefined : props['aria-labelledby']}
        ref={setElement}
        collisionPadding={8}
        style={{ ...props.style, translate: `${shift}px 0` }}
        className={`radix-menu-surface z-[110] ${className}`}
        data-tako-menu="true"
      >
        {menuItems(children)}
      </Menu.SubContent>
    </Menu.Portal>
  );
}

export const MenuSurface = React.forwardRef<
  HTMLDivElement,
  OverlayAnchor & {
    open?: boolean;
    onClose: (restoreFocus?: boolean) => void;
    className?: string;
    style?: React.CSSProperties;
    label?: string;
    initialFocus?: 'first' | 'last' | 'none';
    collisionPadding?: React.ComponentProps<typeof Menu.Content>['collisionPadding'];
    children: React.ReactNode;
  } & Omit<React.HTMLAttributes<HTMLDivElement>, 'onClose'>
>(
  (
    {
      open = true,
      onClose,
      anchor,
      point,
      anchorOffset,
      side = 'bottom',
      align = 'start',
      sideOffset = 4,
      holdPosition,
      initialFocus = 'none',
      collisionPadding = 8,
      children,
      className = '',
      style,
      label,
      ...props
    },
    forwardedRef
  ) => {
    open = useOverlayOpen() && open;
    const virtual = useVirtualAnchor({ anchor, point, holdPosition, anchorOffset }, open);
    const content = useRef<HTMLDivElement | null>(null);
    const opener = useRef<HTMLElement | null>(null);
    const setRef = useOverlayRef(content, forwardedRef);
    const cleanStyle = { ...style };
    delete cleanStyle.position;
    delete cleanStyle.left;
    delete cleanStyle.top;
    delete cleanStyle.transform;
    return (
      <Menu.Root
        open={open}
        modal={false}
        onOpenChange={(next) => {
          if (!next) onClose(false);
        }}
      >
        <Menu.Anchor virtualRef={virtual} />
        <Menu.Portal>
          <MenuContent
            {...props}
            ref={setRef}
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={collisionPadding}
            aria-label={label || props['aria-label'] || 'Menu'}
            data-tako-menu="true"
            className={`radix-menu-surface ${className}`}
            style={cleanStyle}
            onOpenAutoFocus={(event) => {
              opener.current = anchor || (document.activeElement as HTMLElement | null);
              lastMenuOpener = opener.current;
              event.preventDefault();
              if (initialFocus === 'none') content.current?.focus();
              else
                queueMicrotask(() => {
                  const items = content.current?.querySelectorAll<HTMLElement>(
                    '[role^="menuitem"]:not([data-disabled])'
                  );
                  items?.item(initialFocus === 'last' ? items.length - 1 : 0)?.focus();
                });
            }}
            onCloseAutoFocus={(event) =>
              returnFocus(event, content.current, anchor || opener.current)
            }
            onFocusOutside={(event) => {
              if ((event.target as Element)?.matches?.('.xterm-helper-textarea')) {
                event.preventDefault();
                queueMicrotask(() => content.current?.focus({ preventScroll: true }));
              }
            }}
            onInteractOutside={(event) => {
              if (
                anchor?.contains(event.target as Node) ||
                (event.target as Element)?.closest?.('[data-tako-menu]')
              )
                event.preventDefault();
            }}
          >
            {menuItems(children)}
          </MenuContent>
        </Menu.Portal>
      </Menu.Root>
    );
  }
);

export const PopoverSurface = React.forwardRef<
  HTMLDivElement,
  OverlayAnchor & {
    open?: boolean;
    onClose: () => void;
    children: React.ReactNode;
    className?: string;
    style?: React.CSSProperties;
  } & Omit<React.HTMLAttributes<HTMLDivElement>, 'onClose'>
>(
  (
    {
      open = true,
      onClose,
      anchor,
      point,
      side = 'bottom',
      align = 'start',
      sideOffset = 4,
      children,
      className = '',
      style,
      ...props
    },
    ref
  ) => {
    open = useOverlayOpen() && open;
    const virtual = useVirtualAnchor({ anchor, point }, open);
    const local = useRef<HTMLElement | null>(null);
    const setRef = useOverlayRef(local, ref);
    const cleanStyle = { ...style };
    delete cleanStyle.position;
    delete cleanStyle.left;
    delete cleanStyle.top;
    delete cleanStyle.transform;
    return (
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <Popover.Anchor virtualRef={virtual} />
        <Popover.Portal>
          <Popover.Content
            {...props}
            ref={setRef}
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={8}
            className={`radix-popover-surface ${className}`}
            style={cleanStyle}
            aria-describedby={undefined}
            onInteractOutside={(event) => {
              if (anchor?.contains(event.target as Node)) event.preventDefault();
            }}
          >
            {children}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  }
);
