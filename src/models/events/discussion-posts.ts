import { dbconn } from "@/configs/database"
import { Model, Schema } from "mongoose"

export interface IDiscussionPost {
	_id?: string
	eventId: Schema.Types.ObjectId
	userId: Schema.Types.ObjectId
	title: string
	content: string
	images?: string[]
	attachments?: string[]
	isPinned: boolean
	isLocked: boolean
	tags?: string[]
	reactions: {
		like: Schema.Types.ObjectId[]
		helpful: Schema.Types.ObjectId[]
	}
	viewCount: number
	viewedBy: Schema.Types.ObjectId[]
	commentCount: number
	lastActivityAt: Date
	isReported: boolean
	createdAt?: Date
	updatedAt?: Date
}

const discussionPostSchema = new Schema<IDiscussionPost>(
	{
		eventId: {
			type: Schema.Types.ObjectId,
			required: true,
			ref: "Events",
			index: true,
		},
		userId: {
			type: Schema.Types.ObjectId,
			required: true,
			ref: "Users",
			index: true,
		},
		title: {
			type: String,
			required: true,
			trim: true,
		},
		content: {
			type: String,
			required: false,
			default: "",
		},
		images: {
			type: [String],
			default: [],
		},
		attachments: {
			type: [String],
			default: [],
		},
		isPinned: {
			type: Boolean,
			default: false,
			index: true,
		},
		isLocked: {
			type: Boolean,
			default: false,
		},
		tags: {
			type: [String],
			default: [],
			// Indexed once, below (`discussionPostSchema.index({ tags: 1 })`). Declaring it here
			// too made Mongoose log a duplicate-index warning on every cold start.
		},
		reactions: {
			like: {
				type: [Schema.Types.ObjectId],
				ref: "Users",
				default: [],
			},
			helpful: {
				type: [Schema.Types.ObjectId],
				ref: "Users",
				default: [],
			},
		},
		viewCount: {
			type: Number,
			default: 0,
		},
		viewedBy: {
			type: [Schema.Types.ObjectId],
			ref: "Users",
			default: [],
		},
		commentCount: {
			type: Number,
			default: 0,
		},
		lastActivityAt: {
			type: Date,
			default: Date.now,
			index: true,
		},
		isReported: {
			type: Boolean,
			default: false,
			index: true,
		},
	},
	{
		timestamps: true,
	}
)

// Indexes for better query performance
discussionPostSchema.index({ eventId: 1, isPinned: -1, lastActivityAt: -1 })
discussionPostSchema.index({ "reactions.like": -1 })
discussionPostSchema.index({ eventId: 1, createdAt: -1 })
discussionPostSchema.index({ tags: 1 })

export const DiscussionPosts: Model<IDiscussionPost> =
	dbconn.models["DiscussionPosts"] || dbconn.model("DiscussionPosts", discussionPostSchema, "discussion-posts")
