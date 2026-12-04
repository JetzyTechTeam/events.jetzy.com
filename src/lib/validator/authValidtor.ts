import * as yup from "yup"
import { PASSWORD_RULES } from "@/lib/password-rules"

/**
 * A NEW password: every rule in `src/lib/password-rules.ts`, one message per rule broken. Used by
 * every form that sets a password. The login form does not use it — see that file.
 */
const strongPassword = () =>
  PASSWORD_RULES.reduce(
    (schema, rule) => schema.test(rule.key, `Password needs: ${rule.label.toLowerCase()}`, (value) => !value || rule.test(value)),
    yup.string().required("Password is required"),
  )

export const loginValidatorScheme = yup.object().shape({
  email: yup.string().email("Invalid email address.").required("Email is required."),
  password: yup.string().required("Password is required"),
})

export const startSignupValidation = yup.object().shape({
  name: yup.string().trim().required("Name is required."),
  email: yup.string().email("Email must be a valid email address.").required("Email is required"),
  acceptedTerms: yup
    .boolean()
    .oneOf([true], "You must accept the terms and conditions.")
    .required("You must accept the terms and conditions."),
})

export const completeSignupValidation = yup.object().shape({
  password: strongPassword(),
  confirmPassword: yup
    .string()
    .required("Confirm password is required")
    .oneOf([yup.ref("password")], "Password did not match."),
})

export const signupValidation = yup.object().shape({
  firstName: yup.string().required("First name is required."),
  lastName: yup.string().required("Last name is required."),
  email: yup.string().email("Email must be a valid email address.").required("Email is required"),
  password: strongPassword(),

  confirmPassword: yup
    .string()
    .required("Confirm password is required")
    .oneOf([yup.ref("password")], "Password did not match."),
  acceptedTerms: yup
    .boolean()
    .oneOf([true], "You must accept the terms and conditions.")
    .required("You must accept the terms and conditions."),
})

export const FgpwdValidatorScheme = yup.object().shape({
  email: yup.string().email("Invalid email address.").required("Email is required"),
})

export const OTPCodeValidatorScheme = yup.object().shape({
  otp: yup.string().matches(/\d+/, "OTP must be a number.").required("OTP is required."),
})

export const changePasswordValidatorScheme = yup.object().shape({
  newPassword: strongPassword(),
  confirm_password: yup
    .string()
    .required("Confirm password is required")
    .oneOf([yup.ref("newPassword")], "Confirm password must match password."),
})

export const onboardingSchema = yup.object().shape({
  firstName: yup.string().required("First name is required."),
  lastName: yup.string().required("Last name is required."),
  phone: yup.string().required("Phone number is required."),
})

export const setBusinessAccountPasswordValidatorScheme = yup.object().shape({
  password: strongPassword(),
  confirm_password: yup
    .string()
    .required("Confirm password is required")
    .oneOf([yup.ref("password")], "Confirm password must match password."),
})
