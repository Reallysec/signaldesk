// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { create } from "zustand"

import { fetchCurrentUser, signIn, signOut, type AuthUser } from "@/lib/auth"

interface AuthState {
  auth: {
    user: AuthUser | null
    isLoading: boolean
    /** 登录后需要 2FA 验证时为 true */
    needs2FA: boolean
    setUser: (user: AuthUser | null) => void
    fetchUser: () => Promise<void>
    /** 登录，返回 { needs2FA: boolean } */
    login: (email: string, password: string) => Promise<{ needs2FA: boolean }>
    /** 2FA 验证完成 */
    complete2FA: () => void
    logout: () => Promise<void>
    reset: () => void
  }
}

export const useAuthStore = create<AuthState>()((set, get) => ({
  auth: {
    // isLoading 初值是 false 而不是旧版的 true：SSR 阶段路由守卫已经把用户塞进来了，
    // 再从 true 起步会让首屏渲染成骨架，白白丢掉服务端渲染的结果。真正在拉取时由
    // fetchUser 自己置 true。
    user: null,
    isLoading: false,
    needs2FA: false,

    setUser: (user) => set((state) => ({ auth: { ...state.auth, user } })),

    fetchUser: async () => {
      set((state) => ({ auth: { ...state.auth, isLoading: true } }))
      const user = await fetchCurrentUser()
      set((state) => ({ auth: { ...state.auth, user, isLoading: false } }))
    },

    login: async (email, password) => {
      // 后端强制：开了 2FA 只发半会话并返回 mfaRequired。此时 /me 会 403，
      // 所以不拉用户，直接进 OTP 步骤，验证完成后再拉。
      const data = await signIn(email, password)
      if (data?.mfaRequired) {
        set((state) => ({ auth: { ...state.auth, needs2FA: true } }))
        return { needs2FA: true }
      }

      await get().auth.fetchUser()
      return { needs2FA: false }
    },

    complete2FA: () => {
      set((state) => ({ auth: { ...state.auth, needs2FA: false } }))
    },

    logout: async () => {
      await signOut()
      set((state) => ({ auth: { ...state.auth, user: null, needs2FA: false } }))
    },

    reset: () =>
      set((state) => ({
        auth: { ...state.auth, user: null, isLoading: false, needs2FA: false },
      })),
  },
}))
