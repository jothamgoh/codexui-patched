import { inject, provide, ref, type InjectionKey, type Ref } from 'vue'

/** This computer's home folder, '' until it loads: a path under it reads `~/…`. */
const HOME_DIRECTORY_KEY: InjectionKey<Readonly<Ref<string>>> = Symbol('home-directory')

/** Gives the screens below the home folder, for what they show deep in a chat, such as a task's note. */
export function provideHomeDirectory(home: Readonly<Ref<string>>): void {
  provide(HOME_DIRECTORY_KEY, home)
}

/** The home folder the app provides; '' where none is, so paths show as they are. */
export function useHomeDirectory(): Readonly<Ref<string>> {
  return inject(HOME_DIRECTORY_KEY, ref(''))
}
